package api

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

var (
	emailRe  = regexp.MustCompile(`^[^\s@]+@[^\s@]+\.[^\s@]+$`)
	amountRe = regexp.MustCompile(`^\d{1,20}(\.\d{1,8})?$`)
	rateRe   = regexp.MustCompile(`^\d{1,3}(\.\d{1,4})?$`)
	uuidRe   = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)
	ifscRe   = regexp.MustCompile(`^[A-Z]{4}0[A-Z0-9]{6}$`)
	acctRe   = regexp.MustCompile(`^\d{9,18}$`)
	phoneRe  = regexp.MustCompile(`^\+[1-9]\d{7,14}$`) // E.164 with country code, e.g. +919876543210
	inMobRe  = regexp.MustCompile(`^[6-9]\d{9}$`)      // 10-digit Indian mobile (Cashfree bank verification)
)

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

func serverError(w http.ResponseWriter, err error, msg string) {
	slog.Error(msg, "err", err)
	writeError(w, http.StatusInternalServerError, "internal server error")
}

// decodeJSON reads a size-limited body, rejecting unknown fields and trailing data.
func decodeJSON(w http.ResponseWriter, r *http.Request, dst any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, 64<<10)
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON body")
		return false
	}
	if dec.More() {
		writeError(w, http.StatusBadRequest, "body must contain a single JSON object")
		return false
	}
	return true
}

func pathID(w http.ResponseWriter, r *http.Request) (string, bool) {
	id := r.PathValue("id")
	if !uuidRe.MatchString(id) {
		writeError(w, http.StatusNotFound, "not found")
		return "", false
	}
	return id, true
}

func pagination(r *http.Request) (limit, offset int) {
	limit, _ = strconv.Atoi(r.URL.Query().Get("limit"))
	offset, _ = strconv.Atoi(r.URL.Query().Get("offset"))
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	if offset < 0 {
		offset = 0
	}
	return
}

func isUniqueViolation(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23505"
}

// isMaxAdminsError reports the database refusing a third admin (migration 011).
func isMaxAdminsError(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.ConstraintName == "users_max_two_admins"
}

const maxAdminsMsg = "only 2 admin users are allowed; revoke an existing admin first"

// isUniqueViolationOn reports a unique violation on the named constraint/index.
func isUniqueViolationOn(err error, constraint string) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23505" && pgErr.ConstraintName == constraint
}

func isCheckViolation(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23514"
}

func validatePassword(pw string) string {
	n := utf8.RuneCountInString(pw)
	if n < 10 || n > 128 {
		return "password must be 10-128 characters"
	}
	var letter, digit bool
	for _, c := range pw {
		switch {
		case unicode.IsLetter(c):
			letter = true
		case unicode.IsDigit(c):
			digit = true
		}
	}
	if !letter || !digit {
		return "password must contain at least one letter and one digit"
	}
	return ""
}

func validName(n string) bool {
	l := utf8.RuneCountInString(n)
	return l >= 2 && l <= 100
}

func normalizeEmail(e string) string { return strings.ToLower(strings.TrimSpace(e)) }

// normalizePhone removes spaces, dashes, dots and brackets: "+91 98765-43210" -> "+919876543210".
func normalizePhone(p string) string {
	return strings.Map(func(r rune) rune {
		switch r {
		case ' ', '-', '.', '(', ')', '	':
			return -1
		}
		return r
	}, strings.TrimSpace(p))
}

// indianMobile returns the 10-digit national number for a +91 mobile, else "".
func indianMobile(e164 string) string {
	if n, ok := strings.CutPrefix(e164, "+91"); ok && inMobRe.MatchString(n) {
		return n
	}
	return ""
}

func nullIfEmpty(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

// clientIP returns the caller's IP for rate limiting and audit logs.
//
// With N trusted proxies in front of the app (TRUST_PROXY_HOPS=N), each proxy
// appends the address it received the request from to X-Forwarded-For, so the
// real client is the Nth entry from the right. Entries further left can be
// forged by the client and are ignored. With 0 hops the TCP peer is used.
func (s *Server) clientIP(r *http.Request) string {
	if n := s.cfg.ProxyHops; n > 0 {
		if xff := r.Header.Get("X-Forwarded-For"); xff != "" {
			parts := strings.Split(xff, ",")
			i := len(parts) - n
			if i < 0 {
				i = 0
			}
			if ip := strings.TrimSpace(parts[i]); ip != "" {
				return ip
			}
		}
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

// sameOrigin is the CSRF guard for cookie-authenticated endpoints.
func (s *Server) sameOrigin(r *http.Request) bool {
	if origin := r.Header.Get("Origin"); origin != "" {
		return origin == s.cfg.FrontendURL
	}
	ref := r.Header.Get("Referer")
	return ref != "" && (ref == s.cfg.FrontendURL || strings.HasPrefix(ref, s.cfg.FrontendURL+"/"))
}

func (s *Server) audit(ctx context.Context, actorID, action, target string, details any, ip string) {
	var d *string
	if details != nil {
		b, _ := json.Marshal(details)
		str := string(b)
		d = &str
	}
	_, err := s.db.Exec(ctx,
		`INSERT INTO audit_logs (actor_id, action, target, details, ip) VALUES ($1, $2, $3, $4::jsonb, $5)`,
		nullIfEmpty(actorID), action, nullIfEmpty(target), d, ip)
	if err != nil {
		slog.Error("audit log write failed", "err", err, "action", action)
	}
}

// queryList runs a query and maps rows onto T by `db` struct tags.
func queryList[T any](ctx context.Context, q dbtx, sql string, args ...any) ([]T, error) {
	rows, err := q.Query(ctx, sql, args...)
	if err != nil {
		return nil, err
	}
	list, err := pgx.CollectRows(rows, pgx.RowToStructByName[T])
	if err != nil {
		return nil, err
	}
	if list == nil {
		list = []T{}
	}
	return list, nil
}

// creditWallet adds amount (a validated decimal string) to the user's wallet.
func creditWallet(ctx context.Context, q dbtx, userID, asset, amount string) error {
	_, err := q.Exec(ctx, `
		INSERT INTO wallets (user_id, asset, balance) VALUES ($1, $2, $3::numeric)
		ON CONFLICT (user_id, asset) DO UPDATE SET balance = wallets.balance + EXCLUDED.balance`,
		userID, asset, amount)
	return err
}

// debitWallet subtracts amount; returns false if the balance is insufficient.
func debitWallet(ctx context.Context, q dbtx, userID, asset, amount string) (bool, error) {
	tag, err := q.Exec(ctx, `
		UPDATE wallets SET balance = balance - $3::numeric
		WHERE user_id = $1 AND asset = $2 AND balance >= $3::numeric`,
		userID, asset, amount)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() == 1, nil
}

// addLedger records a signed movement. Pass negate=true for debits.
func addLedger(ctx context.Context, q dbtx, userID, asset, amount string, negate bool, kind string, refID *string, note string) error {
	sign := "1"
	if negate {
		sign = "-1"
	}
	_, err := q.Exec(ctx, `
		INSERT INTO ledger (user_id, asset, amount, kind, ref_id, note)
		SELECT $1, $2, $3::numeric * $4::numeric, $5, $6, $7 WHERE $3::numeric <> 0`,
		userID, asset, amount, sign, kind, refID, nullIfEmpty(note))
	return err
}
