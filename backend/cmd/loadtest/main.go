// Command loadtest seeds N users and drives realistic traffic at the API.
//
//	go run ./cmd/loadtest -mode seed -users 10000     # create users + wallets + stakes in the DB
//	go run ./cmd/loadtest -mode run -logins 1000 -concurrency 300 -duration 60s
//	go run ./cmd/loadtest -mode cleanup              # delete all load-test users
//
// Run the API with high rate limits while testing (all traffic comes from one IP):
//
//	AUTH_RATE_LIMIT_PER_MIN=100000 API_RATE_LIMIT_PER_MIN=10000000 ./server
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"log"
	"math/rand"
	"net/http"
	"os"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"makeadeal/internal/security"
)

const (
	password    = "LoadTest-Passw0rd"
	emailPrefix = "loadtest-"
	emailSuffix = "@example.com"
)

func email(i int) string { return fmt.Sprintf("%s%d%s", emailPrefix, i, emailSuffix) }

func main() {
	mode := flag.String("mode", "run", "seed | run | cleanup")
	base := flag.String("base", "http://localhost:8080/api", "API base URL")
	users := flag.Int("users", 10000, "number of seeded load-test users")
	logins := flag.Int("logins", 1000, "distinct users that log in during the run")
	conc := flag.Int("concurrency", 300, "concurrent virtual users")
	dur := flag.Duration("duration", 60*time.Second, "steady-state test duration")
	flag.Parse()

	switch *mode {
	case "seed":
		seed(*users)
	case "cleanup":
		cleanup()
	case "run":
		run(*base, *users, *logins, *conc, *dur)
	default:
		log.Fatalf("unknown mode %q", *mode)
	}
}

func dbURL() string {
	if v := os.Getenv("DATABASE_URL"); v != "" {
		return v
	}
	return "postgres://xcrypto:xcrypto@localhost:5432/xcrypto?sslmode=disable"
}

func mustPool(ctx context.Context) *pgxpool.Pool {
	pool, err := pgxpool.New(ctx, dbURL())
	if err != nil {
		log.Fatal(err)
	}
	return pool
}

// ---------- seed / cleanup ----------

func seed(n int) {
	ctx := context.Background()
	pool := mustPool(ctx)
	defer pool.Close()

	var planID string
	if err := pool.QueryRow(ctx,
		`SELECT id::text FROM staking_plans WHERE is_active AND asset = 'BDX' ORDER BY min_amount LIMIT 1`).Scan(&planID); err != nil {
		log.Fatal("no active BDX plan found; run backend/seed.sql first: ", err)
	}
	hash, err := security.HashPassword(password)
	if err != nil {
		log.Fatal(err)
	}
	start := time.Now()
	like := emailPrefix + "%" + emailSuffix

	tag, err := pool.Exec(ctx, `
		INSERT INTO users (email, password_hash, full_name, email_verified,
		                   country, gov_id_type, gov_id_enc, gov_id_last4, gov_id_hash, gov_id_added_at)
		SELECT $1 || g || $2, $3, 'Load Tester ' || g, true,
		       -- placeholder identity (not a real ID) so ID-gated endpoints like POST /stakes work
		       'IN', 'AADHAAR', '\x00'::bytea, lpad((g % 10000)::text, 4, '0'), 'loadtest:' || $1 || g, now()
		FROM generate_series(1, $4::int) g
		ON CONFLICT (email) DO NOTHING`, emailPrefix, emailSuffix, hash, n)
	if err != nil {
		log.Fatal(err)
	}
	log.Printf("users inserted: %d", tag.RowsAffected())

	if _, err = pool.Exec(ctx, `
		INSERT INTO wallets (user_id, asset, balance)
		SELECT id, 'BDX', 1000000 FROM users WHERE email LIKE $1
		ON CONFLICT (user_id, asset) DO UPDATE SET balance = EXCLUDED.balance`, like); err != nil {
		log.Fatal(err)
	}

	// One existing stake per user, started 0-699 days ago, so accrual math runs on real-looking data.
	tag, err = pool.Exec(ctx, `
		INSERT INTO stakes (user_id, plan_id, asset, amount, rate_percent, rate_period, tenure_months,
		                    monthly_reward, started_at, ends_at)
		SELECT u.id, p.id, p.asset, p.min_amount, p.rate_percent, p.rate_period, p.tenure_months,
		       ROUND(p.min_amount * p.rate_percent / 100 / CASE WHEN p.rate_period = 'year' THEN 12 ELSE 1 END, 8),
		       t.st, t.st + make_interval(months => p.tenure_months)
		FROM users u
		JOIN staking_plans p ON p.id = $2
		CROSS JOIN LATERAL (SELECT now() - make_interval(days => ((hashtext(u.email)::bigint & 1023) % 700)::int) AS st) t
		WHERE u.email LIKE $1 AND NOT EXISTS (SELECT 1 FROM stakes s WHERE s.user_id = u.id)`, like, planID)
	if err != nil {
		log.Fatal(err)
	}
	log.Printf("stakes inserted: %d", tag.RowsAffected())
	if _, err := pool.Exec(ctx, `ANALYZE`); err != nil {
		log.Fatal(err)
	}
	log.Printf("seeded in %s", time.Since(start).Round(time.Millisecond))
}

func cleanup() {
	ctx := context.Background()
	pool := mustPool(ctx)
	defer pool.Close()
	like := emailPrefix + "%" + emailSuffix
	if _, err := pool.Exec(ctx, `DELETE FROM audit_logs WHERE actor_id IN (SELECT id FROM users WHERE email LIKE $1)`, like); err != nil {
		log.Fatal(err)
	}
	// On-chain deposit records block user deletion (ON DELETE RESTRICT); test users only.
	if _, err := pool.Exec(ctx, `DELETE FROM chain_deposits WHERE user_id IN (SELECT id FROM users WHERE email LIKE $1)`, like); err != nil {
		log.Fatal(err)
	}
	// Coin transfers keep both members (no cascade); test users only.
	if _, err := pool.Exec(ctx, `DELETE FROM coin_transfers WHERE sender_id IN (SELECT id FROM users WHERE email LIKE $1)
		OR receiver_id IN (SELECT id FROM users WHERE email LIKE $1)`, like); err != nil {
		log.Fatal(err)
	}
	tag, err := pool.Exec(ctx, `DELETE FROM users WHERE email LIKE $1`, like)
	if err != nil {
		log.Fatal(err)
	}
	log.Printf("deleted %d load-test users (and their wallets, stakes, tokens)", tag.RowsAffected())
}

// ---------- run ----------

type opStats struct {
	lat   []time.Duration
	codes map[int]int
	errs  int
}

type recorder struct {
	mu  sync.Mutex
	ops map[string]*opStats
}

func (r *recorder) add(op string, d time.Duration, code int) {
	r.mu.Lock()
	defer r.mu.Unlock()
	s, ok := r.ops[op]
	if !ok {
		s = &opStats{codes: map[int]int{}}
		r.ops[op] = s
	}
	s.lat = append(s.lat, d)
	s.codes[code]++
	if code < 200 || code >= 300 {
		s.errs++
	}
}

func pct(sorted []time.Duration, p float64) time.Duration {
	if len(sorted) == 0 {
		return 0
	}
	i := int(float64(len(sorted)-1) * p)
	return sorted[i]
}

func (r *recorder) print(elapsed time.Duration) {
	names := make([]string, 0, len(r.ops))
	for k := range r.ops {
		names = append(names, k)
	}
	sort.Strings(names)
	fmt.Printf("\n%-22s %8s %8s %9s %9s %9s %9s %9s  %s\n", "operation", "requests", "errors", "req/s", "p50", "p95", "p99", "max", "status codes")
	var total, totalErr int
	for _, n := range names {
		s := r.ops[n]
		sort.Slice(s.lat, func(i, j int) bool { return s.lat[i] < s.lat[j] })
		total += len(s.lat)
		totalErr += s.errs
		codes := make([]string, 0, len(s.codes))
		for c, k := range s.codes {
			codes = append(codes, fmt.Sprintf("%d×%d", c, k))
		}
		sort.Strings(codes)
		fmt.Printf("%-22s %8d %8d %9.1f %9s %9s %9s %9s  %s\n", n, len(s.lat), s.errs,
			float64(len(s.lat))/elapsed.Seconds(),
			pct(s.lat, .50).Round(100*time.Microsecond), pct(s.lat, .95).Round(100*time.Microsecond),
			pct(s.lat, .99).Round(100*time.Microsecond), s.lat[len(s.lat)-1].Round(100*time.Microsecond),
			strings.Join(codes, " "))
	}
	fmt.Printf("\nTOTAL %d requests, %d errors (%.2f%%), %.0f req/s over %s\n",
		total, totalErr, 100*float64(totalErr)/float64(max(total, 1)), float64(total)/elapsed.Seconds(), elapsed.Round(time.Millisecond))
}

func run(base string, nUsers, logins, conc int, dur time.Duration) {
	client := &http.Client{
		Timeout: 30 * time.Second,
		Transport: &http.Transport{
			MaxIdleConns:        conc * 2,
			MaxIdleConnsPerHost: conc * 2,
			IdleConnTimeout:     90 * time.Second,
		},
	}
	call := func(method, path, token string, body any) (int, []byte) {
		var rdr io.Reader
		if body != nil {
			b, _ := json.Marshal(body)
			rdr = bytes.NewReader(b)
		}
		req, _ := http.NewRequest(method, base+path, rdr)
		if body != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		resp, err := client.Do(req)
		if err != nil {
			return 0, nil
		}
		defer resp.Body.Close()
		data, _ := io.ReadAll(resp.Body)
		return resp.StatusCode, data
	}

	rec := &recorder{ops: map[string]*opStats{}}

	// Phase 1: login burst — `logins` distinct users spread across the seeded range.
	if logins > nUsers {
		logins = nUsers
	}
	fmt.Printf("Phase 1: %d users logging in (concurrency %d)…\n", logins, min(conc, 100))
	tokens := make([]string, 0, logins)
	var tmu sync.Mutex
	jobs := make(chan int)
	var wg sync.WaitGroup
	t0 := time.Now()
	for w := 0; w < min(conc, 100); w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := range jobs {
				start := time.Now()
				code, body := call("POST", "/auth/login", "", map[string]string{"email": email(i), "password": password})
				rec.add("POST /auth/login", time.Since(start), code)
				if code == 200 {
					var out struct {
						AccessToken string `json:"access_token"`
					}
					if json.Unmarshal(body, &out) == nil {
						tmu.Lock()
						tokens = append(tokens, out.AccessToken)
						tmu.Unlock()
					}
				}
			}
		}()
	}
	step := max(1, nUsers/logins)
	for k := 0; k < logins; k++ {
		jobs <- 1 + k*step
	}
	close(jobs)
	wg.Wait()
	fmt.Printf("  %d/%d logins succeeded in %s\n", len(tokens), logins, time.Since(t0).Round(time.Millisecond))
	if len(tokens) == 0 {
		log.Fatal("no successful logins; did you run -mode seed and raise the API rate limits?")
	}

	// Discover the plan to stake into.
	_, body := call("GET", "/plans", tokens[0], nil)
	var plans []struct {
		ID        string `json:"id"`
		MinAmount string `json:"min_amount"`
	}
	_ = json.Unmarshal(body, &plans)
	if len(plans) == 0 {
		log.Fatal("no plans returned")
	}

	// Phase 2: steady mixed traffic from `conc` virtual users.
	fmt.Printf("Phase 2: %d concurrent users for %s (mix: 35%% stakes, 25%% wallet, 15%% me, 15%% plans, 7%% ledger, 3%% new stake)…\n", conc, dur)
	var inflight atomic.Int64
	deadline := time.Now().Add(dur)
	t1 := time.Now()
	for w := 0; w < conc; w++ {
		wg.Add(1)
		go func(seed int64) {
			defer wg.Done()
			r := rand.New(rand.NewSource(seed))
			for time.Now().Before(deadline) {
				tok := tokens[r.Intn(len(tokens))]
				var op, method, path string
				var payload any
				switch p := r.Intn(100); {
				case p < 35:
					op, method, path = "GET /stakes", "GET", "/stakes"
				case p < 60:
					op, method, path = "GET /me/wallets", "GET", "/me/wallets"
				case p < 75:
					op, method, path = "GET /me", "GET", "/me"
				case p < 90:
					op, method, path = "GET /plans", "GET", "/plans"
				case p < 97:
					op, method, path = "GET /me/ledger", "GET", "/me/ledger"
				default:
					op, method, path = "POST /stakes", "POST", "/stakes"
					payload = map[string]string{"plan_id": plans[0].ID, "amount": plans[0].MinAmount}
				}
				inflight.Add(1)
				start := time.Now()
				code, _ := call(method, path, tok, payload)
				rec.add(op, time.Since(start), code)
				inflight.Add(-1)
			}
		}(int64(w + 1))
	}
	wg.Wait()
	rec.print(time.Since(t1))
}
