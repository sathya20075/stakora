package api

import (
	"net/http"
	"time"
)

// businessDayRow is one day's new staking in a member's Left and Right legs.
type businessDayRow struct {
	Day       string `db:"day" json:"day"`
	LeftUSD   string `db:"left_usd" json:"left_usd"`
	RightUSD  string `db:"right_usd" json:"right_usd"`
	LeftBDX   string `db:"left_bdx" json:"left_bdx"`
	RightBDX  string `db:"right_bdx" json:"right_bdx"`
	LeftCount int    `db:"left_count" json:"left_count"`
	RightCnt  int    `db:"right_count" json:"right_count"`
}

// handleMyBusiness: GET /api/me/business
// The current month's Left / Right business: stakes approved this month
// anywhere below the member in each leg, day by day (a day runs from one
// matching payout to the next, India time), in USD and BDX. Uses the same leg walk and month window as the matching bonus.
func (s *Server) handleMyBusiness(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	today := matchingDay(time.Now(), s.cfg.MatchingPayout) // the day new business counts for
	month := monthOf(today)
	from, until, err := s.matchingWindow(ctx, s.db, month)
	if err != nil {
		serverError(w, err, "matching window")
		return
	}
	days, err := queryList[businessDayRow](ctx, s.db, `
		WITH RECURSIVE leg AS (
			SELECT id, placement_side AS side FROM users WHERE placement_parent_id = $1
			UNION ALL
			SELECT u.id, leg.side FROM users u JOIN leg ON u.placement_parent_id = leg.id
		)
		SELECT to_char(GREATEST((s.started_at AT TIME ZONE 'Asia/Kolkata' + make_interval(secs => $5))::date, $6::date), 'YYYY-MM-DD') AS day,
		       COALESCE(SUM(s.usdt_amount) FILTER (WHERE leg.side = 'L'), 0)::text AS left_usd,
		       COALESCE(SUM(s.usdt_amount) FILTER (WHERE leg.side = 'R'), 0)::text AS right_usd,
		       COALESCE(SUM(s.amount) FILTER (WHERE leg.side = 'L' AND s.asset = $4), 0)::text AS left_bdx, -- coin totals: platform coin only
		       COALESCE(SUM(s.amount) FILTER (WHERE leg.side = 'R' AND s.asset = $4), 0)::text AS right_bdx,
		       (count(*) FILTER (WHERE leg.side = 'L'))::int AS left_count,
		       (count(*) FILTER (WHERE leg.side = 'R'))::int AS right_count
		FROM leg JOIN stakes s ON s.user_id = leg.id
		WHERE s.status IN ('active', 'redeemed', 'withdrawn') AND s.usdt_amount IS NOT NULL
		  AND s.started_at >= $2 AND s.started_at < $3
		GROUP BY 1 ORDER BY 1`, currentUser(r).ID, from, until, coinSymbol,
		(24*time.Hour - s.cfg.MatchingPayout).Seconds(), month)
	if err != nil {
		serverError(w, err, "business summary")
		return
	}
	paid, matched, err := matchingPaidUSD(ctx, s.db, currentUser(r).ID, month)
	if err != nil {
		serverError(w, err, "matching paid")
		return
	}
	rates, err := loadTeamRates(ctx, s.db, time.Time{})
	if err != nil {
		serverError(w, err, "load rates")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"month":                 month.Format("2006-01-02"), // India time
		"today":                 today.Format("2006-01-02"),
		"paid_usd":              paid,                                  // matching bonus already paid this month
		"matched_usd":           matched,                               // the business it matched
		"next_payout_at":        payoutAt(today, s.cfg.MatchingPayout), // the next daily payout
		"days_in_month":         month.AddDate(0, 1, -1).Day(),
		"ends_at":               until, // unmatched business resets at this moment
		"coin_symbol":           coinSymbol,
		"matching_rate_percent": rates.Matching,
		"days":                  days,
	})
}

// publicPlanRow is what anyone may see about a plan, before logging in.
type publicPlanRow struct {
	Name         string `db:"name" json:"name"`
	MinAmount    string `db:"min_amount" json:"min_amount"`
	MaxAmount    string `db:"max_amount" json:"max_amount"`
	RatePercent  string `db:"rate_percent" json:"rate_percent"`
	RatePeriod   string `db:"rate_period" json:"rate_period"`
	TenureMonths int    `db:"tenure_months" json:"tenure_months"`
}

// handlePublicOverview: GET /api/public/overview (no login)
// For the public welcome page: the active plans and the live BDX price. No
// member data. The price is omitted if KuCoin can't be reached.
func (s *Server) handlePublicOverview(w http.ResponseWriter, r *http.Request) {
	plans, err := queryList[publicPlanRow](r.Context(), s.db, `
		SELECT name, min_amount::text AS min_amount, max_amount::text AS max_amount,
		       rate_percent::text AS rate_percent, rate_period, tenure_months
		FROM staking_plans WHERE is_active AND asset = $1
		ORDER BY staking_plans.tenure_months, staking_plans.min_amount`, coinSymbol)
	if err != nil {
		serverError(w, err, "public plans")
		return
	}
	rates, err := loadTeamRates(r.Context(), s.db, time.Time{})
	if err != nil {
		serverError(w, err, "public rates")
		return
	}
	out := map[string]any{
		"coin_name": coinName, "coin_symbol": coinSymbol, "quote_currency": quoteCurrency,
		"referral_rate_percent": rates.Referral, "matching_rate_percent": rates.Matching,
		"plans": plans,
	}
	if q, err := bdxPrice.quote(r.Context()); err == nil {
		out["bdx_price"], out["price_at"] = q.Price, q.FetchedAt
	}
	w.Header().Set("Cache-Control", "public, max-age=60")
	writeJSON(w, http.StatusOK, out)
}
