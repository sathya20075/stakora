package api

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
)

// ---------- Earnings-backed bonus ----------
//
// Each day every user is due (annual_rate / 365) of their active staked amount.
// The bonus is paid ONLY from recorded platform earnings: if the pool cannot
// cover the day's total, everyone receives the same fraction, so payouts never
// exceed real earnings (enforced again by a CHECK on bonus_runs).

const (
	earningsBonusKey  = "earnings_bonus"
	earningsBonusKind = "earnings_bonus"
	maxBonusRate      = 2.0 // % per year
	bonusLockID       = 727281
	maxCatchUpDays    = 400
)

type earningsBonusSetting struct {
	Enabled    bool   `json:"enabled"`
	AnnualRate string `json:"annual_rate"` // percent per year, e.g. "2"
	StartDate  string `json:"start_date"`  // YYYY-MM-DD: first day that can accrue
}

func loadEarningsBonus(ctx context.Context, q dbtx) (*earningsBonusSetting, error) {
	var raw []byte
	err := q.QueryRow(ctx, `SELECT value FROM app_settings WHERE key = $1`, earningsBonusKey).Scan(&raw)
	if errors.Is(err, pgx.ErrNoRows) {
		return &earningsBonusSetting{AnnualRate: "2", StartDate: time.Now().UTC().Format("2006-01-02")}, nil
	}
	if err != nil {
		return nil, err
	}
	var st earningsBonusSetting
	return &st, json.Unmarshal(raw, &st)
}

// RunEarningsBonus calculates and pays every day from the last run (or the
// start date) up to yesterday. Safe to call repeatedly and from several
// instances: each day is done once, in its own transaction.
func (s *Server) RunEarningsBonus(ctx context.Context) (int, error) {
	st, err := loadEarningsBonus(ctx, s.db)
	if err != nil || !st.Enabled {
		return 0, err
	}
	start, err := time.Parse("2006-01-02", st.StartDate)
	if err != nil {
		return 0, errors.New("earnings bonus start_date is invalid")
	}
	var last *time.Time
	if err := s.db.QueryRow(ctx, `SELECT max(accrual_date) FROM bonus_runs`).Scan(&last); err != nil {
		return 0, err
	}
	day := start
	if last != nil && !last.Before(start) {
		day = last.AddDate(0, 0, 1)
	}
	yesterday := time.Now().UTC().Truncate(24*time.Hour).AddDate(0, 0, -1)
	done := 0
	for !day.After(yesterday) && done < maxCatchUpDays {
		if err := s.runBonusDay(ctx, day, st.AnnualRate); err != nil {
			return done, err
		}
		done++
		day = day.AddDate(0, 0, 1)
	}
	return done, nil
}

func (s *Server) runBonusDay(ctx context.Context, day time.Time, rate string) error {
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock($1)`, bonusLockID); err != nil {
		return err
	}
	var exists bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM bonus_runs WHERE accrual_date = $1)`, day).Scan(&exists); err != nil || exists {
		return err
	}

	// Due per user = active staked amount on that day x rate / 100 / 365.
	// A stake counts from the day it was approved until the day before it was withdrawn.
	if _, err := tx.Exec(ctx, `
		CREATE TEMP TABLE bonus_due ON COMMIT DROP AS
		SELECT user_id, SUM(amount) AS base, ROUND(SUM(amount) * $2::numeric / 100 / 365, 8) AS due
		FROM stakes
		WHERE status IN ('active', 'redeemed', 'withdrawn') AND asset = $3
		  AND started_at < ($1::date + 1)
		  AND (redeemed_at IS NULL OR redeemed_at >= ($1::date + 1))
		GROUP BY user_id
		HAVING SUM(amount) > 0`, day, rate, coinSymbol); err != nil {
		return err
	}
	// Pool = earnings earned up to that day, minus everything already paid.
	var users int
	var ratio string
	if err := tx.QueryRow(ctx, `
		WITH t AS (SELECT count(*)::int AS n, COALESCE(SUM(base), 0) AS tb, COALESCE(SUM(due), 0) AS td FROM bonus_due),
		     p AS (SELECT GREATEST(0,
		              (SELECT COALESCE(SUM(amount), 0) FROM earnings_entries WHERE earned_on <= $1)
		            - (SELECT COALESCE(SUM(paid), 0) FROM bonus_accruals)) AS pool)
		INSERT INTO bonus_runs (accrual_date, annual_rate, eligible_users, total_base, total_due, pool_before, total_paid, funded_ratio)
		SELECT $1, $2::numeric, t.n, t.tb, t.td, p.pool, 0,
		       CASE WHEN t.td = 0 THEN 1 ELSE TRUNC(LEAST(1, p.pool / t.td), 8) END
		FROM t, p
		RETURNING eligible_users, funded_ratio::text`, day, rate).Scan(&users, &ratio); err != nil {
		return err
	}
	// Paid = due x funded ratio, rounded DOWN, so the total never exceeds the pool.
	if _, err := tx.Exec(ctx, `
		INSERT INTO bonus_accruals (user_id, accrual_date, base_amount, due, paid)
		SELECT user_id, $1, base, due, TRUNC(due * $2::numeric, 8) FROM bonus_due`, day, ratio); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `
		UPDATE bonus_runs SET total_paid = (SELECT COALESCE(SUM(paid), 0) FROM bonus_accruals WHERE accrual_date = $1)
		WHERE accrual_date = $1`, day); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `
		INSERT INTO wallets (user_id, asset, earning_balance)
		SELECT user_id, $2, paid FROM bonus_accruals WHERE accrual_date = $1 AND paid > 0
		ON CONFLICT (user_id, asset) DO UPDATE SET earning_balance = wallets.earning_balance + EXCLUDED.earning_balance`, day, coinSymbol); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `
		INSERT INTO ledger (user_id, asset, amount, kind, note, bucket)
		SELECT user_id, $2, paid, $3, 'Earnings bonus for ' || to_char($1::date, 'DD Mon YYYY'), 'earning'
		FROM bonus_accruals WHERE accrual_date = $1 AND paid > 0`, day, coinSymbol, earningsBonusKind); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	slog.Info("earnings bonus run", "date", day.Format("2006-01-02"), "users", users, "funded_ratio", ratio)
	return nil
}

// ---------- reporting ----------

type bonusDay struct {
	Date  string `json:"date"`
	Base  string `json:"base"`
	Due   string `json:"due"`
	Paid  string `json:"paid"`
	Ratio string `json:"funded_ratio"`
}

type bonusPeriod struct {
	Period string `json:"period"`
	Due    string `json:"due"`
	Paid   string `json:"paid"`
	Days   int    `json:"days"`
}

// bonusSummary is what the Profile page and the admin user view show.
func (s *Server) bonusSummary(ctx context.Context, userID string) (map[string]any, error) {
	st, err := loadEarningsBonus(ctx, s.db)
	if err != nil {
		return nil, err
	}
	var latest, month, year, all, staked, expectedDaily string
	var latestDate *string
	err = s.db.QueryRow(ctx, `
		SELECT
		  COALESCE((SELECT paid FROM bonus_accruals WHERE user_id = $1 ORDER BY accrual_date DESC LIMIT 1), 0)::text,
		  (SELECT to_char(max(accrual_date), 'YYYY-MM-DD') FROM bonus_accruals WHERE user_id = $1),
		  COALESCE((SELECT SUM(paid) FROM bonus_accruals WHERE user_id = $1 AND accrual_date >= date_trunc('month', CURRENT_DATE)), 0)::text,
		  COALESCE((SELECT SUM(paid) FROM bonus_accruals WHERE user_id = $1 AND accrual_date >= date_trunc('year', CURRENT_DATE)), 0)::text,
		  COALESCE((SELECT SUM(paid) FROM bonus_accruals WHERE user_id = $1), 0)::text,
		  COALESCE((SELECT SUM(amount) FROM stakes WHERE user_id = $1 AND status = 'active' AND asset = $2), 0)::text,
		  ROUND(COALESCE((SELECT SUM(amount) FROM stakes WHERE user_id = $1 AND status = 'active' AND asset = $2), 0) * $3::numeric / 100 / 365, 8)::text`,
		userID, coinSymbol, st.AnnualRate).Scan(&latest, &latestDate, &month, &year, &all, &staked, &expectedDaily)
	if err != nil {
		return nil, err
	}
	days := []bonusDay{}
	rows, err := s.db.Query(ctx, `
		SELECT to_char(a.accrual_date, 'YYYY-MM-DD'), a.base_amount::text, a.due::text, a.paid::text, r.funded_ratio::text
		FROM bonus_accruals a JOIN bonus_runs r ON r.accrual_date = a.accrual_date
		WHERE a.user_id = $1 ORDER BY a.accrual_date DESC LIMIT 31`, userID)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var d bonusDay
		if err := rows.Scan(&d.Date, &d.Base, &d.Due, &d.Paid, &d.Ratio); err != nil {
			rows.Close()
			return nil, err
		}
		days = append(days, d)
	}
	rows.Close()
	periods := func(trunc, format string, limit int) ([]bonusPeriod, error) {
		out := []bonusPeriod{}
		rows, err := s.db.Query(ctx, `
			SELECT to_char(date_trunc('`+trunc+`', accrual_date), '`+format+`'), SUM(due)::text, SUM(paid)::text, count(*)::int
			FROM bonus_accruals WHERE user_id = $1
			GROUP BY 1 ORDER BY 1 DESC LIMIT `+strconv.Itoa(limit), userID)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		for rows.Next() {
			var p bonusPeriod
			if err := rows.Scan(&p.Period, &p.Due, &p.Paid, &p.Days); err != nil {
				return nil, err
			}
			out = append(out, p)
		}
		return out, rows.Err()
	}
	monthly, err := periods("month", "YYYY-MM", 12)
	if err != nil {
		return nil, err
	}
	yearly, err := periods("year", "YYYY", 10)
	if err != nil {
		return nil, err
	}
	return map[string]any{
		"enabled": st.Enabled, "annual_rate": st.AnnualRate, "coin_symbol": coinSymbol,
		"staked": staked, "expected_daily": expectedDaily,
		"latest_day": latestDate, "latest_paid": latest, "this_month": month, "this_year": year, "all_time": all,
		"daily": days, "monthly": monthly, "yearly": yearly,
	}, nil
}

func (s *Server) handleMyBonus(w http.ResponseWriter, r *http.Request) {
	out, err := s.bonusSummary(r.Context(), currentUser(r).ID)
	if err != nil {
		serverError(w, err, "bonus summary")
		return
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *Server) handleAdminUserBonus(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	out, err := s.bonusSummary(r.Context(), id)
	if err != nil {
		serverError(w, err, "bonus summary")
		return
	}
	writeJSON(w, http.StatusOK, out)
}

// ---------- admin: earnings pool ----------

type earningsEntry struct {
	ID        int64     `db:"id" json:"id"`
	Amount    string    `db:"amount" json:"amount"`
	Source    string    `db:"source" json:"source"`
	Reference string    `db:"reference" json:"reference"`
	EarnedOn  string    `db:"earned_on" json:"earned_on"`
	CreatedBy *string   `db:"created_by" json:"created_by"`
	CreatedAt time.Time `db:"created_at" json:"created_at"`
}

type bonusRun struct {
	Date        string `db:"accrual_date" json:"date"`
	Rate        string `db:"annual_rate" json:"annual_rate"`
	Users       int    `db:"eligible_users" json:"eligible_users"`
	TotalBase   string `db:"total_base" json:"total_base"`
	TotalDue    string `db:"total_due" json:"total_due"`
	PoolBefore  string `db:"pool_before" json:"pool_before"`
	TotalPaid   string `db:"total_paid" json:"total_paid"`
	FundedRatio string `db:"funded_ratio" json:"funded_ratio"`
}

func (s *Server) handleAdminBonus(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	st, err := loadEarningsBonus(ctx, s.db)
	if err != nil {
		serverError(w, err, "bonus settings")
		return
	}
	var earned, paid, available, dueToday string
	if err := s.db.QueryRow(ctx, `
		SELECT (SELECT COALESCE(SUM(amount), 0) FROM earnings_entries)::text,
		       (SELECT COALESCE(SUM(paid), 0) FROM bonus_accruals)::text,
		       GREATEST(0, (SELECT COALESCE(SUM(amount), 0) FROM earnings_entries) - (SELECT COALESCE(SUM(paid), 0) FROM bonus_accruals))::text,
		       ROUND(COALESCE((SELECT SUM(amount) FROM stakes WHERE status = 'active' AND asset = $1), 0) * $2::numeric / 100 / 365, 8)::text`,
		coinSymbol, st.AnnualRate).Scan(&earned, &paid, &available, &dueToday); err != nil {
		serverError(w, err, "pool")
		return
	}
	entries, err := queryList[earningsEntry](ctx, s.db, `
		SELECT e.id, e.amount::text AS amount, e.source, e.reference, to_char(e.earned_on, 'YYYY-MM-DD') AS earned_on,
		       u.email AS created_by, e.created_at
		FROM earnings_entries e LEFT JOIN users u ON u.id = e.created_by ORDER BY e.earned_on DESC, e.id DESC LIMIT 100`)
	if err != nil {
		serverError(w, err, "earnings")
		return
	}
	runs, err := queryList[bonusRun](ctx, s.db, `
		SELECT to_char(accrual_date, 'YYYY-MM-DD') AS accrual_date, annual_rate::text AS annual_rate, eligible_users,
		       total_base::text AS total_base, total_due::text AS total_due, pool_before::text AS pool_before,
		       total_paid::text AS total_paid, funded_ratio::text AS funded_ratio
		FROM bonus_runs ORDER BY accrual_date DESC LIMIT 60`)
	if err != nil {
		serverError(w, err, "runs")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"settings": st, "max_rate": maxBonusRate, "coin_symbol": coinSymbol,
		"earned_total": earned, "paid_total": paid, "pool_available": available, "due_per_day_now": dueToday,
		"entries": entries, "runs": runs,
	})
}

type earningsEntryReq struct {
	Amount    string `json:"amount"`
	Source    string `json:"source"`
	Reference string `json:"reference"`
	EarnedOn  string `json:"earned_on"`
}

// handleAdminAddEarnings records real platform earnings into the bonus pool.
// Entries cannot be edited or deleted (audit trail); a mistake is corrected by
// switching the bonus off and contacting the developers.
func (s *Server) handleAdminAddEarnings(w http.ResponseWriter, r *http.Request) {
	var req earningsEntryReq
	if !decodeJSON(w, r, &req) {
		return
	}
	req.Amount = strings.TrimSpace(req.Amount)
	req.Source, req.Reference = strings.TrimSpace(req.Source), strings.TrimSpace(req.Reference)
	if !positiveAmount(req.Amount) {
		writeError(w, http.StatusBadRequest, "amount must be a positive number with up to 8 decimals")
		return
	}
	if n := utf8.RuneCountInString(req.Source); n < 3 || n > 200 {
		writeError(w, http.StatusBadRequest, "describe where the earnings came from (3-200 characters)")
		return
	}
	if n := utf8.RuneCountInString(req.Reference); n < 3 || n > 200 {
		writeError(w, http.StatusBadRequest, "give a reference such as an invoice or transaction ID (3-200 characters)")
		return
	}
	d, err := time.Parse("2006-01-02", req.EarnedOn)
	if err != nil || d.After(time.Now().UTC()) || d.Year() < 2020 {
		writeError(w, http.StatusBadRequest, "earned-on must be a valid date, not in the future")
		return
	}
	ctx := r.Context()
	actor := currentUser(r).ID
	var id int64
	if err := s.db.QueryRow(ctx, `INSERT INTO earnings_entries (amount, source, reference, earned_on, created_by)
		VALUES ($1::numeric, $2, $3, $4, $5) RETURNING id`, req.Amount, req.Source, req.Reference, d, actor).Scan(&id); err != nil {
		serverError(w, err, "add earnings")
		return
	}
	s.audit(ctx, actor, "admin.earnings_add", strconv.FormatInt(id, 10), req, s.clientIP(r))
	s.handleAdminBonus(w, r)
}

type bonusSettingsReq struct {
	Enabled    *bool   `json:"enabled"`
	AnnualRate *string `json:"annual_rate"`
}

func (s *Server) handleAdminBonusSettings(w http.ResponseWriter, r *http.Request) {
	var req bonusSettingsReq
	if !decodeJSON(w, r, &req) {
		return
	}
	ctx := r.Context()
	st, err := loadEarningsBonus(ctx, s.db)
	if err != nil {
		serverError(w, err, "bonus settings")
		return
	}
	if req.AnnualRate != nil {
		v := strings.TrimSpace(*req.AnnualRate)
		f, err := strconv.ParseFloat(v, 64)
		if err != nil || f <= 0 || f > maxBonusRate || !rateRe.MatchString(v) {
			writeError(w, http.StatusBadRequest, "annual rate must be more than 0 and at most "+strconv.FormatFloat(maxBonusRate, 'f', -1, 64)+" (%)")
			return
		}
		st.AnnualRate = v
	}
	if req.Enabled != nil {
		if *req.Enabled && !st.Enabled {
			// Switching on: accrual starts today, never backdated.
			st.StartDate = time.Now().UTC().Format("2006-01-02")
		}
		st.Enabled = *req.Enabled
	}
	raw, _ := json.Marshal(st)
	actor := currentUser(r).ID
	if _, err := s.db.Exec(ctx, `
		INSERT INTO app_settings (key, value, updated_at, updated_by) VALUES ($1, $2::jsonb, now(), $3)
		ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now(), updated_by = EXCLUDED.updated_by`,
		earningsBonusKey, string(raw), actor); err != nil {
		serverError(w, err, "save bonus settings")
		return
	}
	s.audit(ctx, actor, "admin.earnings_bonus_settings", earningsBonusKey, st, s.clientIP(r))
	s.handleAdminBonus(w, r)
}

// handleAdminRunBonus runs any outstanding days now (normally done hourly in the background).
func (s *Server) handleAdminRunBonus(w http.ResponseWriter, r *http.Request) {
	n, err := s.RunEarningsBonus(r.Context())
	if err != nil {
		serverError(w, err, "run bonus")
		return
	}
	s.audit(r.Context(), currentUser(r).ID, "admin.earnings_bonus_run", "", map[string]int{"days": n}, s.clientIP(r))
	s.handleAdminBonus(w, r)
}
