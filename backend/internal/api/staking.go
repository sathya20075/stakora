package api

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// The platform's single coin. All plans, wallets and stakes use it. Until
// migration 036 it was BELDEX (BDX); older history rows keep asset 'BDX'.
// Internal names such as bdx_price / bdx_amount mean "in the platform coin".
const (
	coinSymbol = "SOL"
	coinName   = "Solana"
	legacyCoin = "BDX"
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
	ID            string    `db:"id" json:"id"`
	PlanName      string    `db:"plan_name" json:"plan_name"`
	FromEarning   string    `db:"from_earning" json:"from_earning"` // part paid from the Earning Balance
	USDTAmount    *string   `db:"usdt_amount" json:"usdt_amount"`   // package price in USDT (null on older stakes)
	BDXPrice      *string   `db:"bdx_price" json:"bdx_price"`       // USDT per BDX used to convert
	Asset         string    `db:"asset" json:"asset"`
	Amount        string    `db:"amount" json:"amount"`
	RatePercent   string    `db:"rate_percent" json:"rate_percent"`
	RatePeriod    string    `db:"rate_period" json:"rate_period"`
	TenureMonths  int       `db:"tenure_months" json:"tenure_months"`
	MonthlyReward string    `db:"monthly_reward" json:"monthly_reward"`
	StartedAt     time.Time `db:"started_at" json:"started_at"`
	EndsAt        time.Time `db:"ends_at" json:"ends_at"`
	Status        string    `db:"status" json:"status"`
	MonthsElapsed int       `db:"months_elapsed" json:"months_elapsed"`
	Accumulated   string    `db:"accumulated" json:"accumulated"`
	TotalReward   string    `db:"total_reward" json:"total_reward"`
	MaturityValue string    `db:"maturity_value" json:"maturity_value"`
	// USD-priced packages: the reward is a USD amount, paid monthly in BDX at
	// that day's price. total_reward / maturity_value above are BDX estimates
	// at the staking-day price.
	MonthlyUSD        *string    `db:"monthly_usd" json:"monthly_usd"`
	TotalRewardUSD    *string    `db:"total_reward_usd" json:"total_reward_usd"`
	MaturityValueUSD  *string    `db:"maturity_value_usd" json:"maturity_value_usd"`
	RewardsPaidMonths int        `db:"rewards_paid_months" json:"rewards_paid_months"`
	NextCreditAt      *time.Time `db:"next_credit_at" json:"next_credit_at"`
	RedeemedAt        *time.Time `db:"redeemed_at" json:"redeemed_at"`
	Redeemable        bool       `db:"redeemable" json:"redeemable"`
	RequestedAt       time.Time  `db:"requested_at" json:"requested_at"`
	DecidedAt         *time.Time `db:"decided_at" json:"decided_at"`
	RejectReason      *string    `db:"reject_reason" json:"reject_reason"`
	WithdrawalTerms int       `db:"withdrawal_terms" json:"withdrawal_terms"` // 1 or 2, see withdrawals.go
	MaturesAt       time.Time `db:"matures_at" json:"matures_at"`             // full principal from here (terms 2: before ends_at)
	// Early withdrawal (after the lock-in, before maturity).
	EmergencyFrom          time.Time  `db:"emergency_from" json:"emergency_from"`
	EmergencyAvailable     bool       `db:"emergency_available" json:"emergency_available"`
	WithdrawalStatus       *string    `db:"withdrawal_status" json:"withdrawal_status"` // pending | paid | rejected
	WithdrawalNet          *string    `db:"withdrawal_net" json:"withdrawal_net"`
	WithdrawalFee          *string    `db:"withdrawal_fee" json:"withdrawal_fee"`
	WithdrawalTx           *string    `db:"withdrawal_tx" json:"withdrawal_tx"`
	WithdrawalRequestedAt  *time.Time `db:"withdrawal_requested_at" json:"withdrawal_requested_at"`
	WithdrawalRejectReason *string    `db:"withdrawal_reject_reason" json:"withdrawal_reject_reason"`
	WithdrawalAddress      *string    `db:"withdrawal_address" json:"withdrawal_address"`
}

const stakeCols = `s.id::text AS id, s.plan_name, s.asset, s.amount::text AS amount,
	s.rate_percent::text AS rate_percent, s.rate_period, s.tenure_months,
	s.monthly_reward::text AS monthly_reward, s.started_at, s.ends_at, s.status, s.from_earning::text AS from_earning,
	s.usdt_amount::text AS usdt_amount, s.bdx_price::text AS bdx_price,
	m.months AS months_elapsed,
	COALESCE(rw.paid_bdx, 0)::text AS accumulated, -- rewards credited so far (BDX)
	COALESCE(rw.paid_months, 0) AS rewards_paid_months,
	s.monthly_usd::text AS monthly_usd,
	(s.monthly_usd * s.tenure_months)::text AS total_reward_usd,
	(s.usdt_amount + s.monthly_usd * s.tenure_months)::text AS maturity_value_usd,
	(s.monthly_reward * s.tenure_months)::text AS total_reward,
	(s.amount + s.monthly_reward * s.tenure_months)::text AS maturity_value,
	-- the next month not paid yet is released on the first 25th after it is completed
	CASE WHEN s.status = 'active' AND COALESCE(rw.paid_months, 0) < s.tenure_months
	     THEN reward_next_release(s.started_at + make_interval(months => COALESCE(rw.paid_months, 0) + 1)) END AS next_credit_at,
	s.redeemed_at,
	s.withdrawal_terms, ` + stakeMaturesSQL + ` AS matures_at,
	(s.status = 'active' AND ` + stakeMaturesSQL + ` <= now()) AS redeemable,
	s.requested_at, s.decided_at, s.reject_reason,
	` + stakeEarlyFromSQL + ` AS emergency_from,
	(s.status = 'active' AND now() >= ` + stakeEarlyFromSQL + ` AND now() < ` + stakeMaturesSQL + `
	 AND wd.status IS DISTINCT FROM 'pending') AS emergency_available,
	wd.status AS withdrawal_status, wd.net_amount::text AS withdrawal_net, wd.fee::text AS withdrawal_fee,
	wd.tx_hash AS withdrawal_tx, wd.requested_at AS withdrawal_requested_at, wd.reject_reason AS withdrawal_reject_reason, wd.to_address AS withdrawal_address`

const stakeFrom = `FROM stakes s
	JOIN staking_plans p ON p.id = s.plan_id
	CROSS JOIN LATERAL (SELECT CASE WHEN s.status IN ('active', 'redeemed', 'withdrawn')
	                                THEN stake_months_elapsed(s.started_at, s.tenure_months, COALESCE(s.redeemed_at, now())) ELSE 0 END AS months) m
	LEFT JOIN LATERAL (SELECT sw.status, sw.net_amount, sw.fee, sw.tx_hash, sw.reject_reason, sw.to_address, sw.requested_at
	                   FROM stake_withdrawals sw WHERE sw.stake_id = s.id ORDER BY sw.requested_at DESC LIMIT 1) wd ON true
	LEFT JOIN LATERAL (SELECT SUM(r.bdx_amount) AS paid_bdx, count(*)::int AS paid_months
	                   FROM stake_rewards r WHERE r.stake_id = s.id) rw ON true`

func (s *Server) userStakes(ctx context.Context, userID string) ([]stakeRow, error) {
	return queryList[stakeRow](ctx, s.db,
		`SELECT `+stakeCols+` `+stakeFrom+` WHERE s.user_id = $1 ORDER BY s.started_at DESC`, userID)
}

// livePlanRow is a package with its USDT price converted to BDX at the live rate.
type livePlanRow struct {
	planRow
	PriceCurrency string     `db:"price_currency" json:"price_currency"` // min/max_amount are in this (USDT)
	BDXPrice      *string    `db:"bdx_price" json:"bdx_price"`           // USDT per BDX; null if unavailable
	PriceAt       *time.Time `db:"price_at" json:"price_at"`
	BDXMin        *string    `db:"bdx_min" json:"bdx_min"` // BDX needed for min_amount USDT
	BDXMax        *string    `db:"bdx_max" json:"bdx_max"`
	BDXMonthlyMin *string    `db:"bdx_monthly_min" json:"bdx_monthly_reward_at_min"` // BDX reward per month at bdx_min
}

// handleListPlans lists active packages. If the live price is unavailable the
// packages are still listed, without BDX amounts (and staking is refused).
func (s *Server) handleListPlans(w http.ResponseWriter, r *http.Request) {
	var price *string
	var at *time.Time
	if q, err := bdxPrice.quote(r.Context()); err == nil {
		price, at = &q.Price, &q.FetchedAt
	}
	bdxMin := `(CEIL(min_amount / $2::numeric * 100000000) / 100000000)`
	list, err := queryList[livePlanRow](r.Context(), s.db, `
		SELECT `+planCols+`, '`+quoteCurrency+`' AS price_currency, $2::text AS bdx_price, $3::timestamptz AS price_at,
		       `+bdxMin+`::numeric(36, 8)::text AS bdx_min,
		       (CEIL(max_amount / $2::numeric * 100000000) / 100000000)::numeric(36, 8)::text AS bdx_max,
		       `+monthlyRewardExpr(bdxMin, "staking_plans")+`::text AS bdx_monthly_min
		FROM staking_plans WHERE is_active AND asset = $1
		ORDER BY staking_plans.tenure_months, staking_plans.min_amount`, coinSymbol, price, at)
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
	Amount string `json:"amount"` // the package price in USDT
	// Optional: the BDX quantity the user was shown and confirmed. If the live
	// price has moved it by more than 1 %, the request is refused with the new
	// quantity so the user can review it.
	BDXAmount string `json:"bdx_amount"`
	// How to pay: "exchange" (default) = 100 % from the Exchange Balance;
	// "split" = 60 % from the Exchange Balance and 40 % from the Earning Balance.
	PaymentOption string `json:"payment_option"`
}

const (
	payExchange = "exchange"
	paySplit    = "split"
)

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
		writeError(w, http.StatusBadRequest, "amount must be the package price in "+quoteCurrency+", with up to 8 decimals")
		return
	}
	req.BDXAmount = strings.TrimSpace(req.BDXAmount)
	if req.BDXAmount != "" && !positiveAmount(req.BDXAmount) {
		writeError(w, http.StatusBadRequest, "bdx_amount must be a positive number with up to 8 decimals")
		return
	}
	req.PaymentOption = strings.TrimSpace(req.PaymentOption)
	if req.PaymentOption == "" {
		req.PaymentOption = payExchange
	}
	if req.PaymentOption != payExchange && req.PaymentOption != paySplit {
		writeError(w, http.StatusBadRequest, `payment_option must be "exchange" (100% Exchange Balance) or "split" (60% Exchange + 40% Earning Balance)`)
		return
	}
	ctx := r.Context()
	userID := currentUser(r).ID

	// The live BDX/USDT price decides how much BDX the package needs.
	quote, err := bdxPrice.quote(ctx)
	if err != nil {
		writePriceError(w, err)
		return
	}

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
			writeError(w, http.StatusBadRequest, "this package costs exactly "+trimZeros(minAmt)+" "+quoteCurrency)
		} else {
			writeError(w, http.StatusBadRequest, "for this package the amount must be between "+trimZeros(minAmt)+" and "+trimZeros(maxAmt)+" "+quoteCurrency)
		}
		return
	}

	usdt := req.Amount
	bdx, err := bdxForUSDT(ctx, tx, usdt, quote.Price)
	if err != nil {
		serverError(w, err, "convert price")
		return
	}
	if req.BDXAmount != "" {
		drifted, err := quoteDrifted(ctx, tx, req.BDXAmount, bdx)
		if err != nil {
			serverError(w, err, "check quote")
			return
		}
		if drifted {
			writeJSON(w, http.StatusConflict, map[string]any{
				"error":      "the " + coinSymbol + " price has changed; this package now needs " + trimZeros(bdx) + " " + coinSymbol + ". Please review and confirm again.",
				"bdx_amount": bdx, "bdx_price": quote.Price, "price_at": quote.FetchedAt,
			})
			return
		}
	}
	priceNote := trimZeros(usdt) + " " + quoteCurrency + " at " + quote.Price + " " + quoteCurrency + "/" + coinSymbol + " on " + quote.Source

	// The payment option: 100 % Exchange Balance, or 60 % Exchange + 40 %
	// Earning (the 40 % is rounded down, so the Exchange part is never under 60 %).
	fromEarning, fromExchange := "0", bdx
	if req.PaymentOption == paySplit {
		if err := tx.QueryRow(ctx, `
			SELECT TRUNC($1::numeric * 40 / 100, 8)::text, ($1::numeric - TRUNC($1::numeric * 40 / 100, 8))::text`,
			bdx).Scan(&fromEarning, &fromExchange); err != nil {
			serverError(w, err, "split payment")
			return
		}
	}
	// Verify the available balances before holding anything.
	var haveExchange, haveEarning string
	if err := tx.QueryRow(ctx, `
		SELECT COALESCE(balance, 0)::text, COALESCE(earning_balance, 0)::text FROM wallets
		WHERE user_id = $1 AND asset = $2 FOR UPDATE`, userID, coinSymbol).Scan(&haveExchange, &haveEarning); err != nil && !errors.Is(err, pgx.ErrNoRows) {
		serverError(w, err, "load balances")
		return
	}
	if haveExchange == "" {
		haveExchange, haveEarning = "0", "0"
	}
	var exchangeShort, earningShort bool
	if err := tx.QueryRow(ctx, `SELECT $1::numeric < $2::numeric, $3::numeric < $4::numeric`,
		haveExchange, fromExchange, haveEarning, fromEarning).Scan(&exchangeShort, &earningShort); err != nil {
		serverError(w, err, "compare balances")
		return
	}
	if earningShort {
		writeError(w, http.StatusBadRequest, "the 60/40 option needs "+trimZeros(fromEarning)+" "+coinSymbol+" (40%) from your Earning Balance, which has "+trimZeros(haveEarning)+" "+coinSymbol)
		return
	}
	if exchangeShort {
		writeError(w, http.StatusBadRequest, "this package needs "+trimZeros(bdx)+" "+coinSymbol+" ("+priceNote+"). "+
			trimZeros(fromExchange)+" "+coinSymbol+" must come from your Exchange Balance, which has "+trimZeros(haveExchange)+" "+coinSymbol)
		return
	}
	if positiveAmount(trimZeros(fromEarning)) {
		ok, err := debitBucket(ctx, tx, userID, coinSymbol, bucketEarning, fromEarning)
		if err != nil {
			serverError(w, err, "debit earning")
			return
		}
		if !ok {
			writeError(w, http.StatusBadRequest, "insufficient Earning Balance")
			return
		}
	}
	ok, err := debitWallet(ctx, tx, userID, coinSymbol, fromExchange)
	if err != nil {
		serverError(w, err, "debit wallet")
		return
	}
	if !ok {
		writeError(w, http.StatusBadRequest, "insufficient Exchange Balance: "+trimZeros(fromExchange)+" "+coinSymbol+" needed")
		return
	}

	var stakeID string
	err = tx.QueryRow(ctx, `
		INSERT INTO stakes (user_id, plan_id, asset, amount, rate_percent, rate_period, tenure_months,
		                    monthly_reward, started_at, ends_at, status, requested_at, from_earning, usdt_amount, bdx_price, monthly_usd, withdrawal_terms)
		SELECT $1, p.id, p.asset, $3::numeric, p.rate_percent, p.rate_period, p.tenure_months,
		       `+monthlyRewardExpr("$3::numeric", "p")+`,
		       now(), now() + make_interval(months => p.tenure_months), -- provisional; reset on approval
		       'pending', now(), $4::numeric, $5::numeric, $6::numeric,
		       `+monthlyRewardExpr("$5::numeric", "p")+`, -- the monthly reward in USD
		       $7
		FROM staking_plans p WHERE p.id = $2
		RETURNING id::text`, userID, req.PlanID, bdx, fromEarning, usdt, quote.Price, termsCurrent).Scan(&stakeID)
	if err != nil {
		serverError(w, err, "insert stake")
		return
	}
	if err := addLedger(ctx, tx, userID, coinSymbol, fromExchange, true, "stake_lock", &stakeID, "Held for stake request: "+priceNote); err != nil {
		serverError(w, err, "ledger")
		return
	}
	if err := addLedgerBucket(ctx, tx, userID, coinSymbol, bucketEarning, fromEarning, true, "stake_lock", &stakeID, "Held for stake request: "+priceNote); err != nil {
		serverError(w, err, "ledger")
		return
	}
	if err := tx.Commit(ctx); err != nil {
		serverError(w, err, "commit")
		return
	}
	s.audit(ctx, userID, "stake.request", stakeID, map[string]string{"plan_id": req.PlanID, "usdt": usdt, "bdx": bdx, "bdx_price": quote.Price, "payment_option": req.PaymentOption, "from_earning": fromEarning}, s.clientIP(r))

	list, err := queryList[stakeRow](ctx, s.db, `SELECT `+stakeCols+` `+stakeFrom+` WHERE s.id = $1`, stakeID)
	if err != nil || len(list) == 0 {
		serverError(w, err, "reload stake")
		return
	}
	writeJSON(w, http.StatusCreated, list[0])
}

// handleRedeemStake is the Maturity Withdrawal: the full principal goes back to
// the Exchange Balance (every reward earned is in Monthly Returns already). It
// is possible once the stake matures: after 12 months, or at the plan's end for
// older stakes. A stake left alone keeps earning until its end date.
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

	var asset, amount string
	var maturesAt time.Time
	var usdPriced bool
	err = tx.QueryRow(ctx, `
		SELECT s.asset, s.amount::text, `+stakeMaturesSQL+`, s.monthly_usd IS NOT NULL
		FROM stakes s
		WHERE s.id = $1 AND s.user_id = $2 AND s.status = 'active'
		FOR UPDATE`, id, userID).
		Scan(&asset, &amount, &maturesAt, &usdPriced)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusNotFound, "active stake not found")
		return
	}
	if err != nil {
		serverError(w, err, "load stake")
		return
	}
	if time.Now().Before(maturesAt) {
		writeError(w, http.StatusBadRequest, "stake matures on "+maturesAt.Format("02 Jan 2006")+"; the full principal can't be withdrawn before that")
		return
	}

	// Pay any monthly reward not credited yet, then return the principal.
	var quote *priceQuote
	if usdPriced {
		if q, err := bdxPrice.quote(ctx); err == nil {
			quote = &q
		}
	}
	if _, err := payStakeRewards(ctx, tx, id, completedMonths, quote); err != nil {
		if errors.Is(err, errPriceUnavailable) {
			writePriceError(w, err)
			return
		}
		serverError(w, err, "pay rewards")
		return
	}
	var reward string
	if err := tx.QueryRow(ctx, `SELECT COALESCE(SUM(bdx_amount), 0)::text FROM stake_rewards WHERE stake_id = $1`, id).Scan(&reward); err != nil {
		serverError(w, err, "sum rewards")
		return
	}
	if _, err := tx.Exec(ctx,
		`UPDATE stakes SET status = 'redeemed', reward = $2::numeric, redeemed_at = now() WHERE id = $1`,
		id, reward); err != nil {
		serverError(w, err, "update stake")
		return
	}
	// Redeemed at maturity without deduction: any emergency request still waiting is moot.
	if _, err := tx.Exec(ctx, `UPDATE stake_withdrawals SET status = 'cancelled', decided_at = now() WHERE stake_id = $1 AND status = 'pending'`, id); err != nil {
		serverError(w, err, "cancel withdrawal request")
		return
	}
	// The principal (the BDX quantity staked) goes back to the Exchange Balance;
	// the rewards were already credited to Monthly Returns month by month.
	if err := creditBucket(ctx, tx, userID, asset, bucketExchange, amount); err != nil {
		serverError(w, err, "credit wallet")
		return
	}
	if err := addLedger(ctx, tx, userID, asset, amount, false, "stake_release", &id, ""); err != nil {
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
