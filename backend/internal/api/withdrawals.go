package api

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
)

// ---------- Emergency withdrawal ----------
//
//  1. A stake is locked when approved.
//  2. For the first 90 days (from approval) emergency withdrawal is disabled.
//  3. After that the user can withdraw early.
//  4. 1% of the BDX locked is deducted.
//  5. The user reviews the amount and confirms, giving their BDX address.
//  6. An admin sends the BDX from Make A Deal's offline wallet (the server's
//     wallet is view-only and cannot send) and records the transaction hash.
//
// Rewards already paid stay with the user; no further months are paid.

const (
	emergencyLockInDays    = 90
	emergencyLockInDaysSQL = "90" // same, for SQL text
	emergencyFeePercent    = "1"
)

// emergencyQuote is what an early withdrawal of a stake would return.
type emergencyQuote struct {
	StakeID       string    `json:"stake_id"`
	Eligible      bool      `json:"eligible"`
	Reason        string    `json:"reason,omitempty"` // why not eligible
	AvailableFrom time.Time `json:"available_from"`   // end of the lock-in
	EndsAt        time.Time `json:"ends_at"`          // maturity (normal redeem after this)
	Principal     string    `json:"principal"`        // BDX locked
	FeePercent    string    `json:"fee_percent"`
	Fee           string    `json:"fee"`        // BDX deducted
	NetAmount     string    `json:"net_amount"` // BDX sent to the user
	USDTAmount    *string   `json:"usdt_amount"`
	FeeUSD        *string   `json:"fee_usd"`
	NetUSD        *string   `json:"net_usd"`
	RewardsPaid   string    `json:"rewards_paid"` // BDX already credited; kept by the user
}

// loadEmergencyQuote computes the quote for one of the user's stakes, locking it when q is a transaction.
func loadEmergencyQuote(ctx context.Context, q dbtx, stakeID, userID string, lock bool) (*emergencyQuote, string, error) {
	forUpdate := ""
	if lock {
		forUpdate = " FOR UPDATE OF s"
	}
	var eq emergencyQuote
	var status string
	var startedAt time.Time
	err := q.QueryRow(ctx, `
		SELECT s.id::text, s.status, s.started_at, s.ends_at, s.amount::text,
		       ROUND(s.amount * $3::numeric / 100, 8)::text,
		       (s.amount - ROUND(s.amount * $3::numeric / 100, 8))::text,
		       s.usdt_amount::text,
		       ROUND(s.usdt_amount * $3::numeric / 100, 2)::text,
		       ROUND(s.usdt_amount - ROUND(s.usdt_amount * $3::numeric / 100, 2), 2)::text,
		       COALESCE((SELECT SUM(r.bdx_amount) FROM stake_rewards r WHERE r.stake_id = s.id), 0)::text
		FROM stakes s WHERE s.id = $1 AND s.user_id = $2`+forUpdate,
		stakeID, userID, emergencyFeePercent).
		Scan(&eq.StakeID, &status, &startedAt, &eq.EndsAt, &eq.Principal, &eq.Fee, &eq.NetAmount,
			&eq.USDTAmount, &eq.FeeUSD, &eq.NetUSD, &eq.RewardsPaid)
	if err != nil {
		return nil, "", err
	}
	eq.FeePercent = emergencyFeePercent
	eq.AvailableFrom = startedAt.AddDate(0, 0, emergencyLockInDays)
	now := time.Now()
	switch {
	case status != "active":
		eq.Reason = "only an active stake can be withdrawn"
	case now.Before(eq.AvailableFrom):
		eq.Reason = "emergency withdrawal is available from " + eq.AvailableFrom.Format("02 Jan 2006") +
			" (after the 90-day lock-in)"
	case !now.Before(eq.EndsAt):
		eq.Reason = "this stake has matured; redeem it instead (no deduction)"
	default:
		eq.Eligible = true
	}
	return &eq, status, nil
}

// handleEmergencyQuote: GET /stakes/{id}/emergency-withdrawal.
func (s *Server) handleEmergencyQuote(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	eq, _, err := loadEmergencyQuote(r.Context(), s.db, id, currentUser(r).ID, false)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusNotFound, "stake not found")
		return
	}
	if err != nil {
		serverError(w, err, "emergency quote")
		return
	}
	writeJSON(w, http.StatusOK, eq)
}

type emergencyReq struct {
	Address   string `json:"address"`    // the user's BDX address to receive the coins
	NetAmount string `json:"net_amount"` // the amount the user reviewed; must match
}

// handleEmergencyWithdraw: POST /stakes/{id}/emergency-withdrawal.
func (s *Server) handleEmergencyWithdraw(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	var req emergencyReq
	if !decodeJSON(w, r, &req) {
		return
	}
	req.Address = strings.TrimSpace(req.Address)
	if !bdxAddressRe.MatchString(req.Address) {
		writeError(w, http.StatusBadRequest, "enter a valid "+coinSymbol+" address to receive the coins")
		return
	}
	ctx := r.Context()
	uid := currentUser(r).ID

	// Coins must leave Make A Deal: refuse our own central or deposit addresses.
	st, err := loadDepositSetting(ctx, s.db)
	if err != nil {
		serverError(w, err, "load deposit settings")
		return
	}
	var ours bool
	if err := s.db.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM users WHERE bdx_deposit_address = $1)`, req.Address).Scan(&ours); err != nil {
		serverError(w, err, "check address")
		return
	}
	if ours || req.Address == st.Address {
		writeError(w, http.StatusBadRequest, "that is a Make A Deal deposit address; enter your own wallet or exchange address")
		return
	}

	tx, err := s.db.Begin(ctx)
	if err != nil {
		serverError(w, err, "begin tx")
		return
	}
	defer tx.Rollback(ctx)

	eq, _, err := loadEmergencyQuote(ctx, tx, id, uid, true)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusNotFound, "stake not found")
		return
	}
	if err != nil {
		serverError(w, err, "emergency quote")
		return
	}
	if !eq.Eligible {
		writeError(w, http.StatusBadRequest, eq.Reason)
		return
	}
	if req.NetAmount != "" && !sameAmount(req.NetAmount, eq.NetAmount) {
		writeJSON(w, http.StatusConflict, map[string]any{"error": "the amount has changed; please review it again", "quote": eq})
		return
	}

	// Pay any month that has already completed, then stop the stake.
	var quote *priceQuote
	if q, err := bdxPrice.quote(ctx); err == nil {
		quote = &q
	}
	if _, err := payStakeRewards(ctx, tx, id, quote); err != nil {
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
		`UPDATE stakes SET status = 'withdrawn', reward = $2::numeric, redeemed_at = now() WHERE id = $1`, id, reward); err != nil {
		serverError(w, err, "update stake")
		return
	}
	var wid string
	err = tx.QueryRow(ctx, `
		INSERT INTO stake_withdrawals (stake_id, user_id, asset, principal, fee_percent, fee, net_amount, usdt_amount, to_address)
		SELECT s.id, s.user_id, s.asset, $2::numeric, $3::numeric, $4::numeric, $5::numeric, s.usdt_amount, $6
		FROM stakes s WHERE s.id = $1
		RETURNING id::text`, id, eq.Principal, eq.FeePercent, eq.Fee, eq.NetAmount, req.Address).Scan(&wid)
	if isUniqueViolationOn(err, "stake_withdrawals_one_per_stake") {
		writeError(w, http.StatusConflict, "this stake already has a withdrawal")
		return
	}
	if err != nil {
		serverError(w, err, "create withdrawal")
		return
	}
	if err := tx.Commit(ctx); err != nil {
		serverError(w, err, "commit")
		return
	}
	s.audit(ctx, uid, "stake.emergency_withdraw", id, map[string]any{"withdrawal": wid, "net_amount": eq.NetAmount, "fee": eq.Fee, "address": req.Address}, s.clientIP(r))
	s.writeWithdrawal(w, r, http.StatusCreated, wid)
}

// sameAmount compares two decimal strings numerically ("1.5" == "1.50000000").
func sameAmount(a, b string) bool {
	ua, ok1 := parseUnits(a)
	ub, ok2 := parseUnits(b)
	return ok1 && ok2 && ua == ub
}

// parseUnits turns a decimal string with up to 8 decimals into 1e-8 units.
func parseUnits(v string) (int64, bool) {
	v = strings.TrimSpace(v)
	if !amountRe.MatchString(v) || len(v) > 18 {
		return 0, false
	}
	whole, frac, _ := strings.Cut(v, ".")
	frac += strings.Repeat("0", 8-len(frac))
	var n int64
	for _, c := range whole + frac {
		n = n*10 + int64(c-'0')
	}
	return n, true
}

type withdrawalRow struct {
	ID           string     `db:"id" json:"id"`
	StakeID      string     `db:"stake_id" json:"stake_id"`
	PlanName     string     `db:"plan_name" json:"plan_name"`
	Principal    string     `db:"principal" json:"principal"`
	FeePercent   string     `db:"fee_percent" json:"fee_percent"`
	Fee          string     `db:"fee" json:"fee"`
	NetAmount    string     `db:"net_amount" json:"net_amount"`
	USDTAmount   *string    `db:"usdt_amount" json:"usdt_amount"`
	ToAddress    string     `db:"to_address" json:"to_address"`
	Status       string     `db:"status" json:"status"`
	RequestedAt  time.Time  `db:"requested_at" json:"requested_at"`
	DecidedAt    *time.Time `db:"decided_at" json:"decided_at"`
	TxHash       *string    `db:"tx_hash" json:"tx_hash"`
	RejectReason *string    `db:"reject_reason" json:"reject_reason"`
}

const withdrawalCols = `w.id::text AS id, w.stake_id::text AS stake_id, p.name AS plan_name, w.principal::text AS principal,
	w.fee_percent::text AS fee_percent, w.fee::text AS fee, w.net_amount::text AS net_amount, w.usdt_amount::text AS usdt_amount,
	w.to_address, w.status, w.requested_at, w.decided_at, w.tx_hash, w.reject_reason`

const withdrawalFrom = `FROM stake_withdrawals w JOIN stakes s ON s.id = w.stake_id JOIN staking_plans p ON p.id = s.plan_id`

func (s *Server) writeWithdrawal(w http.ResponseWriter, r *http.Request, status int, id string) {
	list, err := queryList[withdrawalRow](r.Context(), s.db, `SELECT `+withdrawalCols+` `+withdrawalFrom+` WHERE w.id = $1`, id)
	if err != nil || len(list) == 0 {
		serverError(w, err, "load withdrawal")
		return
	}
	writeJSON(w, status, list[0])
}

// handleMyWithdrawals: GET /me/withdrawals.
func (s *Server) handleMyWithdrawals(w http.ResponseWriter, r *http.Request) {
	limit, offset := pagination(r)
	list, err := queryList[withdrawalRow](r.Context(), s.db, `SELECT `+withdrawalCols+` `+withdrawalFrom+`
		WHERE w.user_id = $1 ORDER BY w.requested_at DESC LIMIT $2 OFFSET $3`, currentUser(r).ID, limit, offset)
	if err != nil {
		serverError(w, err, "list withdrawals")
		return
	}
	writeJSON(w, http.StatusOK, list)
}

// ---------- admin ----------

type adminWithdrawalRow struct {
	withdrawalRow
	UserID    string  `db:"user_id" json:"user_id"`
	UserName  string  `db:"user_name" json:"user_name"`
	Username  *string `db:"username" json:"username"`
	CryptoID  *string `db:"crypto_id" json:"crypto_id"`
	Email     string  `db:"email" json:"email"`
	DecidedBy *string `db:"decided_by" json:"decided_by"`
}

// handleAdminWithdrawals: ?status=pending (default) | paid | rejected | all, ?q= search.
func (s *Server) handleAdminWithdrawals(w http.ResponseWriter, r *http.Request) {
	limit, offset := pagination(r)
	status := r.URL.Query().Get("status")
	switch status {
	case "":
		status = "pending"
	case "pending", "paid", "rejected", "all":
	default:
		writeError(w, http.StatusBadRequest, "status must be pending, paid, rejected or all")
		return
	}
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	if len(q) > 100 {
		q = q[:100]
	}
	order := "w.requested_at ASC" // oldest first: the queue to pay
	if status != "pending" {
		order = "COALESCE(w.decided_at, w.requested_at) DESC"
	}
	list, err := queryList[adminWithdrawalRow](r.Context(), s.db, `
		SELECT `+withdrawalCols+`, u.id::text AS user_id, u.full_name AS user_name, u.username, u.crypto_id, u.email,
		       dd.username AS decided_by
		`+withdrawalFrom+` JOIN users u ON u.id = w.user_id LEFT JOIN users dd ON dd.id = w.decided_by
		WHERE ($1 = 'all' OR w.status = $1)
		  AND ($2 = '' OR u.full_name ILIKE $3 OR u.username ILIKE $3 OR u.email ILIKE $3 OR u.crypto_id ILIKE $3
		       OR w.tx_hash ILIKE $3 OR w.to_address ILIKE $3)
		ORDER BY `+order+` LIMIT $4 OFFSET $5`, status, q, "%"+escapeLike(q)+"%", limit, offset)
	if err != nil {
		serverError(w, err, "list withdrawals")
		return
	}
	writeJSON(w, http.StatusOK, list)
}

// lockPendingWithdrawal locks a pending withdrawal; writes 404/409 and returns ok=false otherwise.
func lockPendingWithdrawal(w http.ResponseWriter, r *http.Request, tx pgx.Tx, id string) (stakeID string, ok bool) {
	var status string
	err := tx.QueryRow(r.Context(), `SELECT stake_id::text, status FROM stake_withdrawals WHERE id = $1 FOR UPDATE`, id).Scan(&stakeID, &status)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusNotFound, "withdrawal not found")
		return "", false
	}
	if err != nil {
		serverError(w, err, "load withdrawal")
		return "", false
	}
	if status != "pending" {
		writeError(w, http.StatusConflict, "this withdrawal is already "+status)
		return "", false
	}
	return stakeID, true
}

// handleAdminWithdrawalPaid: POST /admin/withdrawals/{id}/paid {tx_hash}.
// Call it after sending the BDX from the offline wallet.
func (s *Server) handleAdminWithdrawalPaid(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	var req struct {
		TxHash string `json:"tx_hash"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	req.TxHash = strings.ToLower(strings.TrimSpace(req.TxHash))
	if !txidRe.MatchString(req.TxHash) {
		writeError(w, http.StatusBadRequest, "enter the 64-character transaction hash of the BDX you sent")
		return
	}
	ctx := r.Context()
	actor := currentUser(r).ID
	tx, err := s.db.Begin(ctx)
	if err != nil {
		serverError(w, err, "begin tx")
		return
	}
	defer tx.Rollback(ctx)
	if _, ok := lockPendingWithdrawal(w, r, tx, id); !ok {
		return
	}
	_, err = tx.Exec(ctx, `UPDATE stake_withdrawals SET status = 'paid', tx_hash = $2, decided_at = now(), decided_by = $3 WHERE id = $1`,
		id, req.TxHash, actor)
	if isUniqueViolation(err) {
		writeError(w, http.StatusConflict, "that transaction hash is already recorded for another withdrawal")
		return
	}
	if err != nil {
		serverError(w, err, "mark paid")
		return
	}
	if err := tx.Commit(ctx); err != nil {
		serverError(w, err, "commit")
		return
	}
	s.audit(ctx, actor, "admin.withdrawal_paid", id, req, s.clientIP(r))
	s.writeWithdrawal(w, r, http.StatusOK, id)
}

// handleAdminWithdrawalReject: POST /admin/withdrawals/{id}/reject {reason}.
// The stake goes back to active, as if the withdrawal was never asked for.
func (s *Server) handleAdminWithdrawalReject(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	var req struct {
		Reason string `json:"reason"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	reason := strings.TrimSpace(req.Reason)
	if n := utf8.RuneCountInString(reason); n < 3 || n > 200 {
		writeError(w, http.StatusBadRequest, "please give a reason of 3-200 characters (the user will see it)")
		return
	}
	ctx := r.Context()
	actor := currentUser(r).ID
	tx, err := s.db.Begin(ctx)
	if err != nil {
		serverError(w, err, "begin tx")
		return
	}
	defer tx.Rollback(ctx)
	stakeID, ok := lockPendingWithdrawal(w, r, tx, id)
	if !ok {
		return
	}
	if _, err := tx.Exec(ctx, `UPDATE stake_withdrawals SET status = 'rejected', reject_reason = $2, decided_at = now(), decided_by = $3 WHERE id = $1`,
		id, reason, actor); err != nil {
		serverError(w, err, "reject withdrawal")
		return
	}
	if _, err := tx.Exec(ctx, `UPDATE stakes SET status = 'active', redeemed_at = NULL WHERE id = $1 AND status = 'withdrawn'`, stakeID); err != nil {
		serverError(w, err, "reactivate stake")
		return
	}
	if err := tx.Commit(ctx); err != nil {
		serverError(w, err, "commit")
		return
	}
	s.audit(ctx, actor, "admin.withdrawal_rejected", id, req, s.clientIP(r))
	s.writeWithdrawal(w, r, http.StatusOK, id)
}
