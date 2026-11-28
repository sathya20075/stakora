package api

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// The platform's single coin. All plans, wallets and stakes use it.
const (
	coinSymbol = "BDX"
	coinName   = "BELDEX"
)

// monthlyRewardExpr computes the fixed per-month reward for `amt` under a plan/stake row `x`.
func monthlyRewardExpr(amt, x string) string {
	return `ROUND(` + amt + ` * ` + x + `.rate_percent / 100 / CASE WHEN ` + x + `.rate_period = 'year' THEN 12 ELSE 1 END, 8)`
}

var planCols = `id::text AS id, name, asset, rate_percent::text AS rate_percent, rate_period, tenure_months,
	min_amount::text AS min_amount, max_amount::text AS max_amount,
	` + monthlyRewardExpr("min_amount", "staking_plans") + `::text AS monthly_reward_at_min,
	(` + monthlyRewardExpr("min_amount", "staking_plans") + ` * tenure_months)::text AS total_reward_at_min,
	description, is_active, created_at`

type planRow struct {
	ID                 string    `db:"id" json:"id"`
	Name               string    `db:"name" json:"name"`
	Asset              string    `db:"asset" json:"asset"`
	RatePercent        string    `db:"rate_percent" json:"rate_percent"`
	RatePeriod         string    `db:"rate_period" json:"rate_period"`
	TenureMonths       int       `db:"tenure_months" json:"tenure_months"`
	MinAmount          string    `db:"min_amount" json:"min_amount"`
	MaxAmount          string    `db:"max_amount" json:"max_amount"`
	MonthlyRewardAtMin string    `db:"monthly_reward_at_min" json:"monthly_reward_at_min"`
	TotalRewardAtMin   string    `db:"total_reward_at_min" json:"total_reward_at_min"`
	Description        string    `db:"description" json:"description"`
	IsActive           bool      `db:"is_active" json:"is_active"`
	CreatedAt          time.Time `db:"created_at" json:"created_at"`
}

type stakeRow struct {
	ID            string     `db:"id" json:"id"`
	PlanName      string     `db:"plan_name" json:"plan_name"`
	Asset         string     `db:"asset" json:"asset"`
	Amount        string     `db:"amount" json:"amount"`
	RatePercent   string     `db:"rate_percent" json:"rate_percent"`
	RatePeriod    string     `db:"rate_period" json:"rate_period"`
	TenureMonths  int        `db:"tenure_months" json:"tenure_months"`
	MonthlyReward string     `db:"monthly_reward" json:"monthly_reward"`
	StartedAt     time.Time  `db:"started_at" json:"started_at"`
	EndsAt        time.Time  `db:"ends_at" json:"ends_at"`
	Status        string     `db:"status" json:"status"`
	MonthsElapsed int        `db:"months_elapsed" json:"months_elapsed"`
	Accumulated   string     `db:"accumulated" json:"accumulated"`
	TotalReward   string     `db:"total_reward" json:"total_reward"`
	MaturityValue string     `db:"maturity_value" json:"maturity_value"`
	NextCreditAt  *time.Time `db:"next_credit_at" json:"next_credit_at"`
	RedeemedAt    *time.Time `db:"redeemed_at" json:"redeemed_at"`
	Redeemable    bool       `db:"redeemable" json:"redeemable"`
	RequestedAt   time.Time  `db:"requested_at" json:"requested_at"`
	DecidedAt     *time.Time `db:"decided_at" json:"decided_at"`
	RejectReason  *string    `db:"reject_reason" json:"reject_reason"`
}

const stakeCols = `s.id::text AS id, p.name AS plan_name, s.asset, s.amount::text AS amount,
	s.rate_percent::text AS rate_percent, s.rate_period, s.tenure_months,
	s.monthly_reward::text AS monthly_reward, s.started_at, s.ends_at, s.status,
	m.months AS months_elapsed,
	(CASE WHEN s.status = 'redeemed' THEN s.reward ELSE s.monthly_reward * m.months END)::text AS accumulated,
	(s.monthly_reward * s.tenure_months)::text AS total_reward,
	(s.amount + s.monthly_reward * s.tenure_months)::text AS maturity_value,
	CASE WHEN s.status = 'active' AND m.months < s.tenure_months
	     THEN s.started_at + make_interval(months => m.months + 1) END AS next_credit_at,
	s.redeemed_at,
	(s.status = 'active' AND s.ends_at <= now()) AS redeemable,
	s.requested_at, s.decided_at, s.reject_reason`

const stakeFrom = `FROM stakes s
	JOIN staking_plans p ON p.id = s.plan_id
	CROSS JOIN LATERAL (SELECT CASE WHEN s.status IN ('active', 'redeemed')
	                                THEN stake_months_elapsed(s.started_at, s.tenure_months, now()) ELSE 0 END AS months) m`

func (s *Server) userStakes(ctx context.Context, userID string) ([]stakeRow, error) {
	return queryList[stakeRow](ctx, s.db,
		`SELECT `+stakeCols+` `+stakeFrom+` WHERE s.user_id = $1 ORDER BY s.started_at DESC`, userID)
}

func (s *Server) handleListPlans(w http.ResponseWriter, r *http.Request) {
	list, err := queryList[planRow](r.Context(), s.db,
		`SELECT `+planCols+` FROM staking_plans WHERE is_active AND asset = $1 ORDER BY staking_plans.tenure_months, staking_plans.min_amount`, coinSymbol)
	if err != nil {
		serverError(w, err, "list plans")
		return
	}
	writeJSON(w, http.StatusOK, list)
}

func (s *Server) handleMyStakes(w http.ResponseWriter, r *http.Request) {
	list, err := s.userStakes(r.Context(), currentUser(r).ID)
	if err != nil {
		serverError(w, err, "list stakes")
		return
	}
	writeJSON(w, http.StatusOK, list)
}

type createStakeReq struct {
	PlanID string `json:"plan_id"`
	Amount string `json:"amount"`
}

// handleCreateStake locks `amount` BDX from the wallet for the plan's tenure.
// Start and end dates are fixed at this moment and never change.
// maxPendingRequests caps how many stake requests one user can have waiting.
const maxPendingRequests = 10

// handleCreateStake records a stake REQUEST: the amount is held from the wallet
// right away and the stake waits as 'pending' until an admin approves it (the
// tenure then starts) or rejects it (the amount is returned).
func (s *Server) handleCreateStake(w http.ResponseWriter, r *http.Request) {
	var req createStakeReq
	if !decodeJSON(w, r, &req) {
		return
	}
	req.Amount = strings.TrimSpace(req.Amount)
	if !uuidRe.MatchString(req.PlanID) {
		writeError(w, http.StatusBadRequest, "invalid plan")
		return
	}
	if !amountRe.MatchString(req.Amount) {
		writeError(w, http.StatusBadRequest, "amount must be a positive number with up to 8 decimals")
		return
	}
	ctx := r.Context()
	userID := currentUser(r).ID

	tx, err := s.db.Begin(ctx)
	if err != nil {
		serverError(w, err, "begin tx")
		return
	}
	defer tx.Rollback(ctx)

	var pending int
	if err := tx.QueryRow(ctx, `SELECT count(*) FROM stakes WHERE user_id = $1 AND status = 'pending'`, userID).Scan(&pending); err != nil {
		serverError(w, err, "count pending")
		return
	}
	if pending >= maxPendingRequests {
		writeError(w, http.StatusBadRequest, "you already have stake requests waiting for approval; please wait for an admin to review them")
		return
	}

	var active, inRange bool
	var minAmt, maxAmt string
	err = tx.QueryRow(ctx, `
		SELECT is_active AND asset = $3,
		       ($2::numeric >= min_amount AND $2::numeric <= max_amount AND $2::numeric > 0),
		       min_amount::text, max_amount::text
		FROM staking_plans WHERE id = $1 FOR SHARE`, req.PlanID, req.Amount, coinSymbol).
		Scan(&active, &inRange, &minAmt, &maxAmt)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && !active) {
		writeError(w, http.StatusBadRequest, "plan not available")
		return
	}
	if err != nil {
		serverError(w, err, "load plan")
		return
	}
	if !inRange {
		if minAmt == maxAmt {
			writeError(w, http.StatusBadRequest, "this plan requires exactly "+trimZeros(minAmt)+" "+coinSymbol)
		} else {
			writeError(w, http.StatusBadRequest, "amount must be between "+trimZeros(minAmt)+" and "+trimZeros(maxAmt)+" "+coinSymbol)
		}
		return
	}

	ok, err := debitWallet(ctx, tx, userID, coinSymbol, req.Amount)
	if err != nil {
		serverError(w, err, "debit wallet")
		return
	}
	if !ok {
		writeError(w, http.StatusBadRequest, "insufficient "+coinSymbol+" balance")
		return
	}

	var stakeID string
	err = tx.QueryRow(ctx, `
		INSERT INTO stakes (user_id, plan_id, asset, amount, rate_percent, rate_period, tenure_months,
		                    monthly_reward, started_at, ends_at, status, requested_at)
		SELECT $1, p.id, p.asset, $3::numeric, p.rate_percent, p.rate_period, p.tenure_months,
		       `+monthlyRewardExpr("$3::numeric", "p")+`,
		       now(), now() + make_interval(months => p.tenure_months), -- provisional; reset on approval
		       'pending', now()
		FROM staking_plans p WHERE p.id = $2
		RETURNING id::text`, userID, req.PlanID, req.Amount).Scan(&stakeID)
	if err != nil {
		serverError(w, err, "insert stake")
		return
	}
	if err := addLedger(ctx, tx, userID, coinSymbol, req.Amount, true, "stake_lock", &stakeID, "Held for stake request (awaiting approval)"); err != nil {
		serverError(w, err, "ledger")
		return
	}
	if err := tx.Commit(ctx); err != nil {
		serverError(w, err, "commit")
		return
	}
	s.audit(ctx, userID, "stake.request", stakeID, map[string]string{"plan_id": req.PlanID, "amount": req.Amount}, s.clientIP(r))

	list, err := queryList[stakeRow](ctx, s.db, `SELECT `+stakeCols+` `+stakeFrom+` WHERE s.id = $1`, stakeID)
	if err != nil || len(list) == 0 {
		serverError(w, err, "reload stake")
		return
	}
	writeJSON(w, http.StatusCreated, list[0])
}

// handleRedeemStake releases principal + every accumulated monthly reward once
// the fixed end date has passed.
func (s *Server) handleRedeemStake(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	userID := currentUser(r).ID

	tx, err := s.db.Begin(ctx)
	if err != nil {
		serverError(w, err, "begin tx")
		return
	}
	defer tx.Rollback(ctx)

	var asset, amount, reward string
	var endsAt time.Time
	err = tx.QueryRow(ctx, `
		SELECT asset, amount::text, ends_at, (monthly_reward * tenure_months)::text
		FROM stakes
		WHERE id = $1 AND user_id = $2 AND status = 'active'
		FOR UPDATE`, id, userID).
		Scan(&asset, &amount, &endsAt, &reward)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusNotFound, "active stake not found")
		return
	}
	if err != nil {
		serverError(w, err, "load stake")
		return
	}
	if time.Now().Before(endsAt) {
		writeError(w, http.StatusBadRequest, "stake matures on "+endsAt.Format("02 Jan 2006")+"; it cannot be redeemed early")
		return
	}

	if _, err := tx.Exec(ctx,
		`UPDATE stakes SET status = 'redeemed', reward = $2::numeric, redeemed_at = now() WHERE id = $1`,
		id, reward); err != nil {
		serverError(w, err, "update stake")
		return
	}
	if _, err := tx.Exec(ctx, `
		INSERT INTO wallets (user_id, asset, balance) VALUES ($1, $2, $3::numeric + $4::numeric)
		ON CONFLICT (user_id, asset) DO UPDATE SET balance = wallets.balance + EXCLUDED.balance`,
		userID, asset, amount, reward); err != nil {
		serverError(w, err, "credit wallet")
		return
	}
	if err := addLedger(ctx, tx, userID, asset, amount, false, "stake_release", &id, ""); err != nil {
		serverError(w, err, "ledger")
		return
	}
	if err := addLedger(ctx, tx, userID, asset, reward, false, "stake_reward", &id, ""); err != nil {
		serverError(w, err, "ledger")
		return
	}
	if err := tx.Commit(ctx); err != nil {
		serverError(w, err, "commit")
		return
	}
	s.audit(ctx, userID, "stake.redeem", id, map[string]string{"amount": amount, "reward": reward}, s.clientIP(r))
	writeJSON(w, http.StatusOK, map[string]string{"id": id, "principal": amount, "reward": reward, "asset": asset})
}

func trimZeros(dec string) string {
	if !strings.Contains(dec, ".") {
		return dec
	}
	dec = strings.TrimRight(dec, "0")
	return strings.TrimSuffix(dec, ".")
}
