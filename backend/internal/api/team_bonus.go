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

// ---------- Referral bonus (2 %) and matching bonus (1 %) ----------
//
// Both are credited to the Earning Balance and recorded in their own tables,
// which make a second payment for the same stake or month impossible.

const (
	referralRatePercent = "2"
	matchingRatePercent = "1"
	referralBonusKind   = "referral_bonus"
	matchingBonusKind   = "matching_bonus"
	matchingKey         = "matching_bonus"
	maxMatchingCatchUp  = 3 // months handled per maintenance run
)

// grantReferralBonus pays the staker's sponsor 2 % of stake id. Called inside
// the transaction that approves the stake. Paid in the stake's coin at the
// staking price, i.e. 2 % of the coins staked (2 % of the USD price at that price).
func grantReferralBonus(ctx context.Context, tx pgx.Tx, stakeID string) error {
	var referrer, staker, asset, bdx, who string
	var usd, price *string
	err := tx.QueryRow(ctx, `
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
		stakeID, referralRatePercent).Scan(&referrer, &staker, &bdx, &usd, &price, &asset, &who)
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
	note := "Referral bonus " + referralRatePercent + "% on " + who + "'s stake"
	if usd != nil {
		note += " (" + trimZeros(*usd) + " " + quoteCurrency + ")"
	}
	return addLedgerBucket(ctx, tx, referrer, asset, bucketEarning, bdx, false, referralBonusKind, &stakeID, note)
}

// ---------- matching months (India time) ----------
//
// A matching month is a calendar month in India time (IST, UTC+5:30, no
// daylight saving). Business counts only in the month it happens in: whatever
// is not matched by the other side when the month ends is reset to zero, and
// counting starts fresh. Months are keyed by their first day (a UTC-midnight
// date, as stored in matching_runs.month).

var indiaTime = time.FixedZone("IST", 5*60*60+30*60)

// matchingMonthKey is the first day of the India-time month that contains t.
func matchingMonthKey(t time.Time) time.Time {
	t = t.In(indiaTime)
	return time.Date(t.Year(), t.Month(), 1, 0, 0, 0, 0, time.UTC)
}

// matchingWindow is the [start, end) of a matching month: midnight India time
// to midnight India time, except that it never starts before the end of the
// last paid month (the switch from UTC months), so no business counts twice.
func matchingWindow(ctx context.Context, q dbtx, month time.Time) (start, end time.Time, err error) {
	start = time.Date(month.Year(), month.Month(), 1, 0, 0, 0, 0, indiaTime)
	end = start.AddDate(0, 1, 0)
	var lastEnd *time.Time
	if err = q.QueryRow(ctx, `SELECT max(period_end) FROM matching_runs WHERE month < $1`, month).Scan(&lastEnd); err != nil {
		return
	}
	if lastEnd != nil && lastEnd.After(start) && lastEnd.Before(end) {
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

// RunMatchingBonus pays the matching bonus for every finished month not paid
// yet (from the release month on). Returns the number of months processed.
// If the live price is unavailable, it waits for the next run.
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
	}
	if err := json.Unmarshal(raw, &st); err != nil {
		return 0, err
	}
	start, err := time.Parse("2006-01-02", st.StartMonth)
	if err != nil {
		return 0, errors.New("matching_bonus start_month is invalid")
	}
	var last *time.Time
	if err := s.db.QueryRow(ctx, `SELECT max(month) FROM matching_runs`).Scan(&last); err != nil {
		return 0, err
	}
	month := start
	if last != nil && !last.Before(start) {
		month = last.AddDate(0, 1, 0)
	}
	thisMonth := matchingMonthKey(time.Now())
	done := 0
	for month.Before(thisMonth) && done < maxMatchingCatchUp {
		quote, err := bdxPrice.quote(ctx)
		if err != nil {
			slog.Warn("matching bonus: live price unavailable; will retry", "month", month.Format("2006-01"), "err", err)
			return done, nil
		}
		if err := s.runMatchingMonth(ctx, month, quote); err != nil {
			return done, err
		}
		done++
		month = month.AddDate(0, 1, 0)
	}
	return done, nil
}

func (s *Server) runMatchingMonth(ctx context.Context, month time.Time, quote priceQuote) error {
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	from, until, err := matchingWindow(ctx, tx, month)
	if err != nil {
		return err
	}
	// The run row first: a second run of the same month fails here.
	if _, err := tx.Exec(ctx, `
		INSERT INTO matching_runs (month, bdx_price, users_paid, total_usd, total_bdx, period_start, period_end, asset)
		VALUES ($1, $2::numeric, 0, 0, 0, $3, $4, $5)`,
		month, quote.Price, from, until, coinSymbol); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `
		INSERT INTO matching_bonuses (user_id, month, left_usd, right_usd, matched_usd, rate_percent, bonus_usd, bdx_price, bdx_amount, asset)
		SELECT v.user_id, $3, v.left_usd, v.right_usd, LEAST(v.left_usd, v.right_usd), $4::numeric,
		       ROUND(LEAST(v.left_usd, v.right_usd) * $4::numeric / 100, 8), $5::numeric,
		       ROUND(ROUND(LEAST(v.left_usd, v.right_usd) * $4::numeric / 100, 8) / $5::numeric, 8), $6
		FROM (`+legVolumesSQL+`) v
		WHERE v.left_usd > 0 AND v.right_usd > 0`,
		from, until, month, matchingRatePercent, quote.Price, coinSymbol); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `
		INSERT INTO wallets (user_id, asset, earning_balance)
		SELECT user_id, $2, bdx_amount FROM matching_bonuses WHERE month = $1 AND bdx_amount > 0
		ON CONFLICT (user_id, asset) DO UPDATE SET earning_balance = wallets.earning_balance + EXCLUDED.earning_balance`,
		month, coinSymbol); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `
		INSERT INTO ledger (user_id, asset, amount, kind, note, bucket)
		SELECT user_id, $2, bdx_amount, $3,
		       'Matching bonus ' || $4 || '% for ' || to_char($1::date, 'Mon YYYY') || ': left ' || rtrim(rtrim(left_usd::text, '0'), '.') ||
		       ' / right ' || rtrim(rtrim(right_usd::text, '0'), '.') || ' USDT at ' || rtrim(rtrim(bdx_price::text, '0'), '.') || ' USDT/' || $2,
		       'earning'
		FROM matching_bonuses WHERE month = $1 AND bdx_amount > 0`,
		month, coinSymbol, matchingBonusKind, matchingRatePercent); err != nil {
		return err
	}
	var users int
	if err := tx.QueryRow(ctx, `
		UPDATE matching_runs r SET users_paid = t.n, total_usd = t.usd, total_bdx = t.bdx
		FROM (SELECT count(*)::int AS n, COALESCE(SUM(bonus_usd), 0) AS usd, COALESCE(SUM(bdx_amount), 0) AS bdx
		      FROM matching_bonuses WHERE month = $1) t
		WHERE r.month = $1 RETURNING t.n`, month).Scan(&users); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	slog.Info("matching bonus paid", "month", month.Format("2006-01"), "users", users, "bdx_price", quote.Price)
	return nil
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
	Month       time.Time `db:"month" json:"month"`
	LeftUSD     string    `db:"left_usd" json:"left_usd"`
	RightUSD    string    `db:"right_usd" json:"right_usd"`
	MatchedUSD  string    `db:"matched_usd" json:"matched_usd"`
	RatePercent string    `db:"rate_percent" json:"rate_percent"`
	BonusUSD    string    `db:"bonus_usd" json:"bonus_usd"`
	BDXPrice    string    `db:"bdx_price" json:"bdx_price"`
	BDXAmount   string    `db:"bdx_amount" json:"bdx_amount"`
	Asset       string    `db:"asset" json:"asset"`
	CreatedAt   time.Time `db:"created_at" json:"created_at"`
}

// teamBonusSummary is the referral and matching history of one user, plus this
// month's leg volumes so far.
func (s *Server) teamBonusSummary(ctx context.Context, userID string) (map[string]any, error) {
	referrals, err := queryList[referralBonusRow](ctx, s.db, `
		SELECT r.stake_id::text AS stake_id, u.username AS referred, u.full_name AS referred_name, p.name AS plan_name,
		       s.usdt_amount::text AS stake_usd, r.rate_percent::text AS rate_percent, r.usd_amount::text AS usd_amount,
		       r.bdx_price::text AS bdx_price, r.bdx_amount::text AS bdx_amount, r.asset, r.created_at
		FROM referral_bonuses r
		JOIN users u ON u.id = r.referred_id
		JOIN stakes s ON s.id = r.stake_id
		JOIN staking_plans p ON p.id = s.plan_id
		WHERE r.referrer_id = $1 ORDER BY r.created_at DESC LIMIT 200`, userID)
	if err != nil {
		return nil, err
	}
	matching, err := queryList[matchingBonusRow](ctx, s.db, `
		SELECT month, left_usd::text AS left_usd, right_usd::text AS right_usd, matched_usd::text AS matched_usd,
		       rate_percent::text AS rate_percent, bonus_usd::text AS bonus_usd, bdx_price::text AS bdx_price,
		       bdx_amount::text AS bdx_amount, asset, created_at
		FROM matching_bonuses WHERE user_id = $1 ORDER BY month DESC LIMIT 60`, userID)
	if err != nil {
		return nil, err
	}
	var refTotal, matchTotal string
	if err := s.db.QueryRow(ctx, `
		SELECT (SELECT COALESCE(SUM(bdx_amount), 0) FROM referral_bonuses WHERE referrer_id = $1 AND asset = $2)::text,
		       (SELECT COALESCE(SUM(bdx_amount), 0) FROM matching_bonuses WHERE user_id = $1 AND asset = $2)::text`,
		userID, coinSymbol).Scan(&refTotal, &matchTotal); err != nil {
		return nil, err
	}
	// This month so far, for this user only: walk down each leg.
	month := matchingMonthKey(time.Now())
	from, until, err := matchingWindow(ctx, s.db, month)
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
	return map[string]any{
		"coin_symbol":           coinSymbol,
		"referral_rate_percent": referralRatePercent,
		"matching_rate_percent": matchingRatePercent,
		"referral_total_bdx":    refTotal,
		"matching_total_bdx":    matchTotal,
		"referrals":             referrals,
		"matching":              matching,
		"this_month": map[string]any{
			"month": month.Format("2006-01-02"), "left_usd": left, "right_usd": right,
			"paid_after": month.AddDate(0, 1, 0).Format("2006-01-02"), // next month, after midnight India time
			"ends_at":    until,                                       // unmatched business resets at this moment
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
