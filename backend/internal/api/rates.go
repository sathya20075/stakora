package api

import (
	"context"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// ---------- Referral and matching bonus rates ----------
//
// Both are paid to the Earning Balance. Admins can see the rates; only the
// Super Admin changes them, at any time. A new referral rate applies to stakes
// approved from then on, a new matching rate from the next payout. What was
// already paid is never worked out again. (The Monthly Returns rate belongs to
// each plan: see handleAdminUpdatePlan, also Super Admin only.)

const maxTeamRate = 20 // percent; also a CHECK on team_bonus_rates

var teamRateRe = regexp.MustCompile(`^\d{1,2}(\.\d{1,2})?$`)

type teamRates struct {
	Referral string // percent, e.g. "2" or "1.5"
	Matching string
}

// loadTeamRates returns the rates that applied at a moment (a zero time: now).
func loadTeamRates(ctx context.Context, q dbtx, at time.Time) (teamRates, error) {
	var when *time.Time
	if !at.IsZero() {
		when = &at
	}
	var r teamRates
	err := q.QueryRow(ctx, `
		SELECT trim_scale(referral_percent)::text, trim_scale(matching_percent)::text FROM team_bonus_rates
		WHERE $1::timestamptz IS NULL OR changed_at <= $1 ORDER BY id DESC LIMIT 1`, when).Scan(&r.Referral, &r.Matching)
	return r, err
}

type rateChange struct {
	Referral  string    `db:"referral" json:"referral_rate_percent"`
	Matching  string    `db:"matching" json:"matching_rate_percent"`
	ChangedAt time.Time `db:"changed_at" json:"changed_at"`
	ChangedBy *string   `db:"changed_by" json:"changed_by"`
}

// handleAdminRates: GET /api/admin/rates
func (s *Server) handleAdminRates(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	rates, err := loadTeamRates(ctx, s.db, time.Time{})
	if err != nil {
		serverError(w, err, "load rates")
		return
	}
	changes, err := queryList[rateChange](ctx, s.db, `
		SELECT trim_scale(t.referral_percent)::text AS referral, trim_scale(t.matching_percent)::text AS matching,
		       t.changed_at, COALESCE(u.username, u.full_name) AS changed_by
		FROM team_bonus_rates t LEFT JOIN users u ON u.id = t.changed_by
		WHERE t.changed_at > '2000-01-02' ORDER BY t.id DESC LIMIT 50`)
	if err != nil {
		serverError(w, err, "rate changes")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"referral_rate_percent": rates.Referral, "matching_rate_percent": rates.Matching, "max_rate_percent": strconv.Itoa(maxTeamRate),
		"next_payout_at": payoutAt(matchingDay(time.Now(), s.cfg.MatchingPayout), s.cfg.MatchingPayout), // when a matching change first applies
		"changes":        changes,
	})
}

type ratesReq struct {
	Referral string `json:"referral_rate_percent"`
	Matching string `json:"matching_rate_percent"`
}

// handleAdminUpdateRates: PUT /api/admin/rates (Super Admin)
func (s *Server) handleAdminUpdateRates(w http.ResponseWriter, r *http.Request) {
	var req ratesReq
	if !decodeJSON(w, r, &req) {
		return
	}
	for _, f := range []struct {
		name string
		v    *string
	}{{"referral", &req.Referral}, {"matching", &req.Matching}} {
		*f.v = strings.TrimSpace(*f.v)
		n, err := strconv.ParseFloat(*f.v, 64)
		if err != nil || !teamRateRe.MatchString(*f.v) || n > maxTeamRate {
			writeError(w, http.StatusBadRequest, "the "+f.name+" rate must be from 0 to "+strconv.Itoa(maxTeamRate)+" (%), with up to 2 decimals")
			return
		}
	}
	ctx := r.Context()
	actor := currentUser(r).ID
	before, err := loadTeamRates(ctx, s.db, time.Time{})
	if err != nil {
		serverError(w, err, "load rates")
		return
	}
	// Saving the same rates again adds no history line.
	tag, err := s.db.Exec(ctx, `
		INSERT INTO team_bonus_rates (referral_percent, matching_percent, changed_by)
		SELECT $1::numeric, $2::numeric, $3::uuid
		FROM (SELECT referral_percent, matching_percent FROM team_bonus_rates ORDER BY id DESC LIMIT 1) l
		WHERE l.referral_percent <> $1::numeric OR l.matching_percent <> $2::numeric`,
		req.Referral, req.Matching, actor)
	if err != nil {
		serverError(w, err, "save rates")
		return
	}
	if tag.RowsAffected() > 0 {
		s.audit(ctx, actor, "admin.team_rates", "team_bonus_rates", map[string]string{
			"referral_from": before.Referral, "referral_to": req.Referral, "matching_from": before.Matching, "matching_to": req.Matching,
		}, s.clientIP(r))
	}
	s.handleAdminRates(w, r)
}
