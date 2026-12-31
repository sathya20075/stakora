package api

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
)

// ---------- Referral bonus and matching bonus ----------
//
// The rates are set by the Super Admin (rates.go). Both are credited to the Earning Balance and recorded in their own tables,
// which make a second payment for the same stake or day impossible.

const (
	referralBonusKind  = "referral_bonus"
	matchingBonusKind  = "matching_bonus"
	matchingKey        = "matching_bonus"
	maxMatchingCatchUp = 3 // months caught up per run
)

// grantReferralBonus pays the staker's sponsor the referral rate on stake id. Called inside
// the transaction that approves the stake. Paid in the stake's coin at the
// staking price, i.e. that share of the coins staked.
func grantReferralBonus(ctx context.Context, tx pgx.Tx, stakeID string) error {
	rates, err := loadTeamRates(ctx, tx, time.Time{})
	if err != nil {
		return err
	}
	var referrer, staker, asset, bdx, who string
	var usd, price *string
	err = tx.QueryRow(ctx, `
		INSERT INTO referral_bonuses (stake_id, referrer_id, referred_id, rate_percent, usd_amount, bdx_price, bdx_amount, asset)
		SELECT s.id, u.sponsor_id, s.user_id, $2::numeric,
		       ROUND(s.usdt_amount * $2::numeric / 100, 8), s.bdx_price,
		       TRUNC(s.amount * $2::numeric / 100, 8), s.asset
		FROM stakes s JOIN users u ON u.id = s.user_id
		WHERE s.id = $1 AND u.sponsor_id IS NOT NULL
		ON CONFLICT (stake_id) DO NOTHING
		RETURNING referrer_id::text, referred_id::text, bdx_amount::text, usd_amount::text, bdx_price::text,
		          (SELECT asset FROM stakes WHERE id = $1),
		          (SELECT COALESCE('@' || username, full_name) FROM users WHERE id = referred_id)`,
		stakeID, rates.Referral).Scan(&referrer, &staker, &bdx, &usd, &price, &asset, &who)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil // no sponsor, or already paid
	}
	if err != nil {
		return err
	}
	if !positiveAmount(trimZeros(bdx)) {
		return nil
	}
	if err := creditBucket(ctx, tx, referrer, asset, bucketEarning, bdx); err != nil {
		return err
	}
	note := "Referral bonus " + rates.Referral + "% on " + who + "'s stake"
	if usd != nil {
		note += " (" + trimZeros(*usd) + " " + quoteCurrency + ")"
	}
	return addLedgerBucket(ctx, tx, referrer, asset, bucketEarning, bdx, false, referralBonusKind, &stakeID, note)
}

// ---------- matching months and daily payouts (India time) ----------
//
// The bonus is paid every day at the payout time (9:30 PM India time unless
// MATCHING_PAYOUT_TIME says otherwise). Business approved after it counts for
// the next day. Business is matched within a calendar month: each payout is
// the matching rate on the smaller leg month to date, less what this month
// already matched, so a new rate only applies to newly matched business and
// unmatched business carries over from day to day. The payout on the month's
// last day closes the month: what is still unmatched is reset to zero.
//
// Days and months are keyed by UTC-midnight dates. A payout that is late (the
// server or the live price was down) still counts only up to its payout time;
// if several days were missed, one payout covers them.

var indiaTime = time.FixedZone("IST", 5*60*60+30*60)

// payoutAt is the payout moment of a day; the clock is an offset from midnight India time.
func payoutAt(day time.Time, clock time.Duration) time.Time {
	return time.Date(day.Year(), day.Month(), day.Day(), 0, 0, 0, 0, indiaTime).Add(clock)
}

// matchingDay is the day whose payout business at t counts for.
func matchingDay(t time.Time, clock time.Duration) time.Time {
	l := t.In(indiaTime)
	day := time.Date(l.Year(), l.Month(), l.Day(), 0, 0, 0, 0, time.UTC)
	if !t.Before(payoutAt(day, clock)) {
		day = day.AddDate(0, 0, 1)
	}
	return day
}

func monthOf(day time.Time) time.Time {
	return time.Date(day.Year(), day.Month(), 1, 0, 0, 0, 0, time.UTC)
}

func lastDayOf(month time.Time) time.Time { return month.AddDate(0, 1, -1) }

// matchingWindow is the [start, end) of a matching month. It ends at the payout
// time of its last day and starts where the month before ended, so no business
// is lost or counts twice. The first month paid daily starts where the last
// monthly payout ended, or at midnight India time.
func (s *Server) matchingWindow(ctx context.Context, q dbtx, month time.Time) (start, end time.Time, err error) {
	start = payoutAt(month, 0)
	end = payoutAt(lastDayOf(month), s.cfg.MatchingPayout)
	var lastEnd *time.Time
	var daily bool
	if err = q.QueryRow(ctx, `
		SELECT (SELECT max(period_end) FROM (SELECT month, period_end FROM matching_runs
		                                     UNION ALL SELECT month, period_end FROM matching_day_runs) r WHERE r.month < $1),
		       EXISTS (SELECT 1 FROM matching_day_runs WHERE month < $1)`, month).Scan(&lastEnd, &daily); err != nil {
		return
	}
	dayBefore := start.AddDate(0, 0, -1)
	if daily {
		start = payoutAt(month.AddDate(0, 0, -1), s.cfg.MatchingPayout)
	}
	if lastEnd != nil && lastEnd.After(dayBefore) && lastEnd.Before(end) {
		start = *lastEnd
	}
	return
}

// legVolumesSQL sums, for every user, the USD value of stakes approved in
// [$1, $2) anywhere in their Left and Right legs (all levels below them).
const legVolumesSQL = `
	WITH RECURSIVE st AS (
		SELECT s.user_id, s.usdt_amount AS amt
		FROM stakes s
		WHERE s.status IN ('active', 'redeemed', 'withdrawn') AND s.usdt_amount IS NOT NULL
		  AND s.started_at >= $1 AND s.started_at < $2
	), up AS (
		SELECT u.placement_parent_id AS anc, u.placement_side AS side, st.amt
		FROM st JOIN users u ON u.id = st.user_id
		WHERE u.placement_parent_id IS NOT NULL
		UNION ALL
		SELECT p.placement_parent_id, p.placement_side, up.amt
		FROM up JOIN users p ON p.id = up.anc
		WHERE p.placement_parent_id IS NOT NULL
	)
	SELECT anc AS user_id,
	       COALESCE(SUM(amt) FILTER (WHERE side = 'L'), 0) AS left_usd,
	       COALESCE(SUM(amt) FILTER (WHERE side = 'R'), 0) AS right_usd
	FROM up GROUP BY anc`

// RunMatchingSchedule pays the matching bonus at each payout time. It also
// catches up at startup, and retries every few minutes after a failure.
func (s *Server) RunMatchingSchedule(ctx context.Context) {
	for {
		wait := 5 * time.Minute
		if n, err := s.RunMatchingBonus(ctx); err != nil {
			if ctx.Err() == nil {
				slog.Error("matching bonus: will retry", "err", err)
			}
		} else {
			if n > 0 {
				slog.Info("matching bonus payouts processed", "payouts", n)
			}
			now := time.Now()
			wait = payoutAt(matchingDay(now, s.cfg.MatchingPayout), s.cfg.MatchingPayout).Sub(now) + 2*time.Second
			if wait > time.Hour {
				wait = time.Hour
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(wait):
		}
	}
}

// RunMatchingBonus makes every payout that is due and not made yet (at most one
// per month: the newest covers earlier missed days). Returns how many were made.
func (s *Server) RunMatchingBonus(ctx context.Context) (int, error) {
	var raw []byte
	if err := s.db.QueryRow(ctx, `SELECT value FROM app_settings WHERE key = $1`, matchingKey).Scan(&raw); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return 0, nil
		}
		return 0, err
	}
	var st struct {
		StartMonth string `json:"start_month"`
		DailyFrom  string `json:"daily_from"` // no payout before this day, except a month's last
	}
	if err := json.Unmarshal(raw, &st); err != nil {
		return 0, err
	}
	next, err := time.Parse("2006-01-02", st.StartMonth)
	if err != nil {
		return 0, errors.New("matching_bonus start_month is invalid")
	}
	var dailyFrom time.Time
	if st.DailyFrom != "" {
		if dailyFrom, err = time.Parse("2006-01-02", st.DailyFrom); err != nil {
			return 0, errors.New("matching_bonus daily_from is invalid")
		}
	}
	var lastMonth, lastDay *time.Time
	if err := s.db.QueryRow(ctx, `SELECT (SELECT max(month) FROM matching_runs), (SELECT max(day) FROM matching_day_runs)`).Scan(&lastMonth, &lastDay); err != nil {
		return 0, err
	}
	if lastMonth != nil && !lastMonth.Before(next) {
		next = lastMonth.AddDate(0, 1, 0)
	}
	if lastDay != nil && !lastDay.Before(next) {
		next = lastDay.AddDate(0, 0, 1)
	}
	newest := matchingDay(time.Now(), s.cfg.MatchingPayout).AddDate(0, 0, -1) // the last payout time that has passed
	done := 0
	for done < maxMatchingCatchUp && !next.After(newest) {
		day, monthEnd := newest, lastDayOf(monthOf(next))
		if monthEnd.Before(day) {
			day = monthEnd
		}
		if day.Before(dailyFrom) && !day.Equal(monthEnd) {
			return done, nil
		}
		quote, err := bdxPrice.quote(ctx)
		if err != nil {
			return done, err
		}
		if err := s.runMatchingDay(ctx, day, quote); err != nil {
			return done, err
		}
		done++
		next = day.AddDate(0, 0, 1)
	}
	return done, nil
}

func (s *Server) runMatchingDay(ctx context.Context, day time.Time, quote priceQuote) error {
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	month := monthOf(day)
	from, _, err := s.matchingWindow(ctx, tx, month)
	if err != nil {
		return err
	}
	until := payoutAt(day, s.cfg.MatchingPayout)
	rates, err := loadTeamRates(ctx, tx, until) // the rate at the payout time, also when paid late
	if err != nil {
		return err
	}
	// The run row first: a second run of the same day waits here, then does nothing.
	tag, err := tx.Exec(ctx, `
		INSERT INTO matching_day_runs (day, month, period_start, period_end, bdx_price, asset)
		VALUES ($1, $2, $3, $4, $5::numeric, $6) ON CONFLICT (day) DO NOTHING`,
		day, month, from, until, quote.Price, coinSymbol)
	if err != nil || tag.RowsAffected() == 0 {
		return err
	}
	if _, err := tx.Exec(ctx, `
		INSERT INTO matching_day_bonuses (user_id, day, month, left_usd, right_usd, matched_usd, rate_percent, bonus_usd, bdx_price, bdx_amount, asset)
		SELECT n.user_id, $3, $4, n.left_usd, n.right_usd, n.new_usd, $5::numeric,
		       ROUND(n.new_usd * $5::numeric / 100, 8), $6::numeric,
		       ROUND(ROUND(n.new_usd * $5::numeric / 100, 8) / $6::numeric, 8), $7
		FROM (SELECT v.user_id, v.left_usd, v.right_usd,
		             LEAST(v.left_usd, v.right_usd) - COALESCE((SELECT SUM(b.matched_usd) FROM matching_day_bonuses b
		                                                        WHERE b.user_id = v.user_id AND b.month = $4), 0) AS new_usd
		      FROM (`+legVolumesSQL+`) v) n
		WHERE n.new_usd > 0`,
		from, until, day, month, rates.Matching, quote.Price, coinSymbol); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `
		INSERT INTO wallets (user_id, asset, earning_balance)
		SELECT user_id, $2, bdx_amount FROM matching_day_bonuses WHERE day = $1 AND bdx_amount > 0
		ON CONFLICT (user_id, asset) DO UPDATE SET earning_balance = wallets.earning_balance + EXCLUDED.earning_balance`,
		day, coinSymbol); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `
		INSERT INTO ledger (user_id, asset, amount, kind, note, bucket)
		SELECT user_id, $2, bdx_amount, $3,
		       'Matching bonus ' || $4 || '% for ' || to_char($1::date, 'DD Mon YYYY') || ': ' || trim_scale(matched_usd) ||
		       ' USDT newly matched (month so far: left ' || trim_scale(left_usd) || ' / right ' || trim_scale(right_usd) ||
		       ') at ' || trim_scale(bdx_price) || ' USDT/' || $2,
		       'earning'
		FROM matching_day_bonuses WHERE day = $1 AND bdx_amount > 0`,
		day, coinSymbol, matchingBonusKind, rates.Matching); err != nil {
		return err
	}
	var users int
	if err := tx.QueryRow(ctx, `
		UPDATE matching_day_runs r SET users_paid = t.n, total_usd = t.usd, total_bdx = t.bdx
		FROM (SELECT count(*)::int AS n, COALESCE(SUM(bonus_usd), 0) AS usd, COALESCE(SUM(bdx_amount), 0) AS bdx
		      FROM matching_day_bonuses WHERE day = $1) t
		WHERE r.day = $1 RETURNING t.n`, day).Scan(&users); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	slog.Info("matching bonus paid", "day", day.Format("2006-01-02"), "users", users, "bdx_price", quote.Price)
	return nil
}

// matchingPaidUSD is the matching bonus (USD) a user was already paid for a
// month, and the business (USD) those payouts matched.
func matchingPaidUSD(ctx context.Context, q dbtx, userID string, month time.Time) (bonus, matched string, err error) {
	err = q.QueryRow(ctx, `
		SELECT COALESCE(SUM(bonus_usd), 0)::text, COALESCE(SUM(matched_usd), 0)::text
		FROM matching_day_bonuses WHERE user_id = $1 AND month = $2`, userID, month).Scan(&bonus, &matched)
	return trimZeros(bonus), trimZeros(matched), err
}

// ---------- reporting ----------

type referralBonusRow struct {
	StakeID      string    `db:"stake_id" json:"stake_id"`
	Referred     *string   `db:"referred" json:"referred"` // username
	ReferredName string    `db:"referred_name" json:"referred_name"`
	PlanName     string    `db:"plan_name" json:"plan_name"`
	StakeUSD     *string   `db:"stake_usd" json:"stake_usd"`
	RatePercent  string    `db:"rate_percent" json:"rate_percent"`
	USDAmount    *string   `db:"usd_amount" json:"usd_amount"`
	BDXPrice     *string   `db:"bdx_price" json:"bdx_price"`
	BDXAmount    string    `db:"bdx_amount" json:"bdx_amount"`
	Asset        string    `db:"asset" json:"asset"` // coin it was paid in (BDX before the switch to SOL)
	CreatedAt    time.Time `db:"created_at" json:"created_at"`
}

type matchingBonusRow struct {
	Day         *time.Time `db:"day" json:"day"` // payout day; null for months paid the old way
	Month       time.Time  `db:"month" json:"month"`
	LeftUSD     string     `db:"left_usd" json:"left_usd"`
	RightUSD    string     `db:"right_usd" json:"right_usd"`
	MatchedUSD  string     `db:"matched_usd" json:"matched_usd"`
	RatePercent string     `db:"rate_percent" json:"rate_percent"`
	BonusUSD    string     `db:"bonus_usd" json:"bonus_usd"`
	BDXPrice    string     `db:"bdx_price" json:"bdx_price"`
	BDXAmount   string     `db:"bdx_amount" json:"bdx_amount"`
	Asset       string     `db:"asset" json:"asset"`
	CreatedAt   time.Time  `db:"created_at" json:"created_at"`
}

// teamBonusSummary is the referral and matching history of one user, plus this
// month's leg volumes so far.
func (s *Server) teamBonusSummary(ctx context.Context, userID string) (map[string]any, error) {
	referrals, err := queryList[referralBonusRow](ctx, s.db, `
		SELECT r.stake_id::text AS stake_id, u.username AS referred, u.full_name AS referred_name, s.plan_name,
		       s.usdt_amount::text AS stake_usd, r.rate_percent::text AS rate_percent, r.usd_amount::text AS usd_amount,
		       r.bdx_price::text AS bdx_price, r.bdx_amount::text AS bdx_amount, r.asset, r.created_at
		FROM referral_bonuses r
		JOIN users u ON u.id = r.referred_id
		JOIN stakes s ON s.id = r.stake_id
		WHERE r.referrer_id = $1 ORDER BY r.created_at DESC LIMIT 200`, userID)
	if err != nil {
		return nil, err
	}
	matching, err := queryList[matchingBonusRow](ctx, s.db, `
		SELECT day, month, left_usd::text AS left_usd, right_usd::text AS right_usd, matched_usd::text AS matched_usd,
		       rate_percent::text AS rate_percent, bonus_usd::text AS bonus_usd, bdx_price::text AS bdx_price,
		       bdx_amount::text AS bdx_amount, asset, created_at
		FROM (SELECT day, month, left_usd, right_usd, matched_usd, rate_percent, bonus_usd, bdx_price, bdx_amount, asset, created_at
		      FROM matching_day_bonuses WHERE user_id = $1
		      UNION ALL
		      SELECT NULL, month, left_usd, right_usd, matched_usd, rate_percent, bonus_usd, bdx_price, bdx_amount, asset, created_at
		      FROM matching_bonuses WHERE user_id = $1) m
		ORDER BY month DESC, day DESC LIMIT 100`, userID)
	if err != nil {
		return nil, err
	}
	var refTotal, matchTotal string
	if err := s.db.QueryRow(ctx, `
		SELECT (SELECT COALESCE(SUM(bdx_amount), 0) FROM referral_bonuses WHERE referrer_id = $1 AND asset = $2)::text,
		       ((SELECT COALESCE(SUM(bdx_amount), 0) FROM matching_bonuses WHERE user_id = $1 AND asset = $2)
		        + (SELECT COALESCE(SUM(bdx_amount), 0) FROM matching_day_bonuses WHERE user_id = $1 AND asset = $2))::text`,
		userID, coinSymbol).Scan(&refTotal, &matchTotal); err != nil {
		return nil, err
	}
	// This month so far, for this user only: walk down each leg.
	day := matchingDay(time.Now(), s.cfg.MatchingPayout)
	month := monthOf(day)
	from, until, err := s.matchingWindow(ctx, s.db, month)
	if err != nil {
		return nil, err
	}
	var left, right string
	if err := s.db.QueryRow(ctx, `
		WITH RECURSIVE leg AS (
			SELECT id, placement_side AS side FROM users WHERE placement_parent_id = $1
			UNION ALL
			SELECT u.id, leg.side FROM users u JOIN leg ON u.placement_parent_id = leg.id
		)
		SELECT COALESCE(SUM(s.usdt_amount) FILTER (WHERE leg.side = 'L'), 0)::text,
		       COALESCE(SUM(s.usdt_amount) FILTER (WHERE leg.side = 'R'), 0)::text
		FROM leg JOIN stakes s ON s.user_id = leg.id
		WHERE s.status IN ('active', 'redeemed', 'withdrawn') AND s.usdt_amount IS NOT NULL
		  AND s.started_at >= $2 AND s.started_at < $3`,
		userID, from, until).Scan(&left, &right); err != nil {
		return nil, err
	}
	paid, matched, err := matchingPaidUSD(ctx, s.db, userID, month)
	if err != nil {
		return nil, err
	}
	rates, err := loadTeamRates(ctx, s.db, time.Time{})
	if err != nil {
		return nil, err
	}
	return map[string]any{
		"coin_symbol":           coinSymbol,
		"referral_rate_percent": rates.Referral,
		"matching_rate_percent": rates.Matching,
		"referral_total_bdx":    refTotal,
		"matching_total_bdx":    matchTotal,
		"referrals":             referrals,
		"matching":              matching,
		"this_month": map[string]any{
			"month": month.Format("2006-01-02"), "left_usd": left, "right_usd": right,
			"paid_usd":       paid,                                // bonus already paid this month
			"matched_usd":    matched,                             // the business it matched
			"next_payout_at": payoutAt(day, s.cfg.MatchingPayout), // the next daily payout
			"paid_after":     day.Format("2006-01-02"),            // its date; read by older app versions
			"ends_at":        until,                               // unmatched business resets at this moment
		},
	}, nil
}

// handleMyTeamBonus: GET /api/me/team-bonus
func (s *Server) handleMyTeamBonus(w http.ResponseWriter, r *http.Request) {
	res, err := s.teamBonusSummary(r.Context(), currentUser(r).ID)
	if err != nil {
		serverError(w, err, "team bonus")
		return
	}
	writeJSON(w, http.StatusOK, res)
}

// handleAdminUserTeamBonus: GET /api/admin/users/{id}/team-bonus
func (s *Server) handleAdminUserTeamBonus(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	res, err := s.teamBonusSummary(r.Context(), id)
	if err != nil {
		serverError(w, err, "team bonus")
		return
	}
	writeJSON(w, http.StatusOK, res)
}
