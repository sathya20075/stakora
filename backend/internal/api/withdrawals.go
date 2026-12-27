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

// ---------- Early withdrawal of a stake ----------
//
// The rules depend on the terms the stake was requested under (migration 038):
//
//	terms 2 (new stakes): "Principal Withdrawal". Not possible for the first 3
//	months; from 3 to 12 months every monthly reward earned so far is deducted
//	from the principal. From 12 months the full principal can be redeemed
//	("Maturity Withdrawal", handleRedeemStake).
//	terms 1 (older stakes): "emergency withdrawal". Not possible for 90 days,
//	then 1% of the principal is deducted; full principal at the plan's end.
//
//  1. A stake is locked when approved; the periods count from approval.
//  2. The user reviews the amount and requests it, giving their BDX address.
//     The stake keeps running (and earning) while the request waits.
//  3. An admin approves it: the stake ends there (months completed by then are
//     paid, and under terms 2 deducted too; no further months), or declines it
//     (nothing changes).
//  4. The admin sends the BDX from Make A Deal's offline wallet (the server's
//     wallet is view-only and cannot send) and records the transaction hash.

const (
	emergencyFeePercent = "1" // terms 1

	termsCurrent = 2 // recorded on every new stake

	// When a stake s can first be ended early, and when its full principal is free.
	stakeEarlyFromSQL = `CASE WHEN s.withdrawal_terms = 2 THEN s.started_at + interval '3 months' ELSE s.started_at + interval '90 days' END`
	stakeMaturesSQL   = `CASE WHEN s.withdrawal_terms = 2 THEN s.started_at + make_interval(months => LEAST(12, s.tenure_months)) ELSE s.ends_at END`
)

// earlyName is what an early withdrawal is called under the stake's terms.
func earlyName(terms int) string {
	if terms == 2 {
		return "principal withdrawal"
	}
	return "emergency withdrawal"
}

// emergencyQuote is what an early withdrawal of a stake would return.
type emergencyQuote struct {
	StakeID       string    `json:"stake_id"`
	Eligible      bool      `json:"eligible"`
	Reason        string    `json:"reason,omitempty"` // why not eligible
	AvailableFrom time.Time `json:"available_from"`   // end of the lock-in
	EndsAt        time.Time `json:"ends_at"`          // maturity (normal redeem after this)
	Terms         int       `json:"terms"`            // withdrawal rules of the stake: 1 or 2
	Principal     string    `json:"principal"`        // BDX locked
	FeePercent    string    `json:"fee_percent"`
	Fee           string    `json:"fee"`        // BDX deducted
	NetAmount     string    `json:"net_amount"` // BDX sent to the user
	USDTAmount    *string   `json:"usdt_amount"`
	FeeUSD        *string   `json:"fee_usd"`
	NetUSD        *string   `json:"net_usd"`
	RewardsPaid   string    `json:"rewards_paid"` // coins already credited; the user keeps them (terms 2: deducted from the principal)
}

// loadEmergencyQuote computes the quote for one of the user's stakes, locking it when q is a transaction.
func loadEmergencyQuote(ctx context.Context, q dbtx, stakeID, userID string, lock bool) (*emergencyQuote, string, error) {
	forUpdate := ""
	if lock {
		forUpdate = " FOR UPDATE OF s"
	}
	var eq emergencyQuote
	var status string
	var requested, nothingLeft bool
	err := q.QueryRow(ctx, `
		SELECT s.id::text, s.status, s.withdrawal_terms, `+stakeEarlyFromSQL+`, `+stakeMaturesSQL+`, s.amount::text,
		       CASE WHEN s.withdrawal_terms = 2 THEN '0' ELSE $3::text END, f.fee::text, (s.amount - f.fee)::text, f.fee >= s.amount,
		       s.usdt_amount::text,
		       -- The rewards were paid at different prices, so terms 2 are shown in coins only.
		       CASE WHEN s.withdrawal_terms = 1 THEN ROUND(s.usdt_amount * $3::numeric / 100, 2) END::text,
		       CASE WHEN s.withdrawal_terms = 1 THEN ROUND(s.usdt_amount - ROUND(s.usdt_amount * $3::numeric / 100, 2), 2) END::text,
		       rw.paid::text,
		       EXISTS (SELECT 1 FROM stake_withdrawals w WHERE w.stake_id = s.id AND w.status = 'pending')
		FROM stakes s
		CROSS JOIN LATERAL (SELECT COALESCE(SUM(r.bdx_amount), 0) AS paid FROM stake_rewards r WHERE r.stake_id = s.id) rw
		CROSS JOIN LATERAL (SELECT CASE WHEN s.withdrawal_terms = 2 THEN rw.paid ELSE ROUND(s.amount * $3::numeric / 100, 8) END AS fee) f
		WHERE s.id = $1 AND s.user_id = $2`+forUpdate,
		stakeID, userID, emergencyFeePercent).
		Scan(&eq.StakeID, &status, &eq.Terms, &eq.AvailableFrom, &eq.EndsAt, &eq.Principal, &eq.FeePercent, &eq.Fee, &eq.NetAmount, &nothingLeft,
			&eq.USDTAmount, &eq.FeeUSD, &eq.NetUSD, &eq.RewardsPaid, &requested)
	if err != nil {
		return nil, "", err
	}
	now := time.Now()
	name, lockIn := earlyName(eq.Terms), "90-day lock-in"
	if eq.Terms == 2 {
		lockIn = "first 3 months"
	}
	switch {
	case status != "active":
		eq.Reason = "only an active stake can be withdrawn"
	case now.Before(eq.AvailableFrom):
		eq.Reason = name + " is available from " + eq.AvailableFrom.Format("02 Jan 2006") +
			" (after the " + lockIn + ")"
	case !now.Before(eq.EndsAt):
		eq.Reason = "this stake has matured; redeem it instead (no deduction)"
	case requested:
		eq.Reason = "you have already requested a withdrawal of this stake; it is waiting for an admin's approval"
	case nothingLeft:
		eq.Reason = nothingLeftMsg
	default:
		eq.Eligible = true
	}
	return &eq, status, nil
}

const nothingLeftMsg = "the rewards earned so far are as much as the principal, so nothing would be left to withdraw early; wait for maturity instead"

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
	Address   string `json:"address"`    // the user's Solana address to receive the coins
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
	if !solAddressRe.MatchString(req.Address) {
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

	var wid string
	err = tx.QueryRow(ctx, `
		INSERT INTO stake_withdrawals (stake_id, user_id, asset, principal, fee_percent, fee, net_amount, usdt_amount, to_address)
		SELECT s.id, s.user_id, s.asset, $2::numeric, $3::numeric, $4::numeric, $5::numeric, s.usdt_amount, $6
		FROM stakes s WHERE s.id = $1
		RETURNING id::text`, id, eq.Principal, eq.FeePercent, eq.Fee, eq.NetAmount, req.Address).Scan(&wid)
	if isUniqueViolationOn(err, "stake_withdrawals_one_per_stake") {
		writeError(w, http.StatusConflict, "this stake already has a withdrawal request")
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
	s.audit(ctx, uid, "stake.emergency_withdraw_request", id, map[string]any{"withdrawal": wid, "net_amount": eq.NetAmount, "fee": eq.Fee, "address": req.Address}, s.clientIP(r))
	s.writeWithdrawal(w, r, http.StatusCreated, wid)
}

// handleCancelEmergency: POST /stakes/{id}/emergency-withdrawal/cancel, while still pending.
func (s *Server) handleCancelEmergency(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	var wid string
	err := s.db.QueryRow(r.Context(), `
		UPDATE stake_withdrawals SET status = 'cancelled', decided_at = now()
		WHERE stake_id = $1 AND user_id = $2 AND status = 'pending'
		RETURNING id::text`, id, currentUser(r).ID).Scan(&wid)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusNotFound, "no withdrawal request is waiting for this stake")
		return
	}
	if err != nil {
		serverError(w, err, "cancel withdrawal")
		return
	}
	s.audit(r.Context(), currentUser(r).ID, "stake.emergency_withdraw_cancel", id, map[string]any{"withdrawal": wid}, s.clientIP(r))
	s.writeWithdrawal(w, r, http.StatusOK, wid)
}

// endStakeEarly pays the months completed so far and ends the stake as withdrawn.
// Under terms 2 the deduction of withdrawal wid is worked out again, so a month
// completed since the request is paid to the user and deducted as well.
// It returns a user-facing reason (and no error) when the stake can't be ended.
func endStakeEarly(ctx context.Context, tx pgx.Tx, stakeID, wid string) (reason string, err error) {
	var status string
	var terms int
	var maturesAt time.Time
	if err := tx.QueryRow(ctx, `SELECT s.status, s.withdrawal_terms, `+stakeMaturesSQL+` FROM stakes s WHERE s.id = $1 FOR UPDATE`, stakeID).Scan(&status, &terms, &maturesAt); err != nil {
		return "", err
	}
	if status != "active" {
		return "the stake is no longer active (" + status + ")", nil
	}
	if !time.Now().Before(maturesAt) {
		return "the stake has matured; decline this request so the user can redeem it without the deduction", nil
	}
	var quote *priceQuote
	if q, err := bdxPrice.quote(ctx); err == nil {
		quote = &q
	}
	if _, err := payStakeRewards(ctx, tx, stakeID, quote); err != nil {
		return "", err
	}
	if terms == 2 {
		tag, err := tx.Exec(ctx, `
			UPDATE stake_withdrawals w SET fee = rw.paid, net_amount = w.principal - rw.paid
			FROM (SELECT COALESCE(SUM(bdx_amount), 0) AS paid FROM stake_rewards WHERE stake_id = $2) rw
			WHERE w.id = $1 AND rw.paid < w.principal`, wid, stakeID)
		if err != nil {
			return "", err
		}
		if tag.RowsAffected() == 0 {
			return nothingLeftMsg, nil
		}
	}
	_, err = tx.Exec(ctx, `
		UPDATE stakes SET status = 'withdrawn', redeemed_at = now(),
		       reward = (SELECT COALESCE(SUM(bdx_amount), 0) FROM stake_rewards WHERE stake_id = $1)
		WHERE id = $1`, stakeID)
	return "", err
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
	FeePercent   string     `db:"fee_percent" json:"fee_percent"` // 0 under terms 2: the fee is the rewards earned
	Terms        int        `db:"terms" json:"terms"`
	Fee          string     `db:"fee" json:"fee"`
	NetAmount    string     `db:"net_amount" json:"net_amount"`
	USDTAmount   *string    `db:"usdt_amount" json:"usdt_amount"`
	ToAddress    string     `db:"to_address" json:"to_address"`
	Status       string     `db:"status" json:"status"`
	RequestedAt  time.Time  `db:"requested_at" json:"requested_at"`
	ApprovedAt   *time.Time `db:"approved_at" json:"approved_at"`
	DecidedAt    *time.Time `db:"decided_at" json:"decided_at"`
	TxHash       *string    `db:"tx_hash" json:"tx_hash"`
	RejectReason *string    `db:"reject_reason" json:"reject_reason"`
}

const withdrawalCols = `w.id::text AS id, w.stake_id::text AS stake_id, p.name AS plan_name, w.principal::text AS principal,
	w.fee_percent::text AS fee_percent, s.withdrawal_terms AS terms, w.fee::text AS fee, w.net_amount::text AS net_amount, w.usdt_amount::text AS usdt_amount,
	w.to_address, w.status, w.requested_at, w.approved_at, w.decided_at, w.tx_hash, w.reject_reason`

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
	case "pending", "approved", "paid", "rejected", "cancelled", "all":
	default:
		writeError(w, http.StatusBadRequest, "status must be pending, approved, paid, rejected, cancelled or all")
		return
	}
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	if len(q) > 100 {
		q = q[:100]
	}
	order := "w.requested_at ASC" // oldest first: the queues to approve and to send
	if status != "pending" && status != "approved" {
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

// lockWithdrawal locks a withdrawal in one of the given statuses; writes 404/409 and returns ok=false otherwise.
func lockWithdrawal(w http.ResponseWriter, r *http.Request, tx pgx.Tx, id string, allowed ...string) (stakeID, status string, ok bool) {
	err := tx.QueryRow(r.Context(), `SELECT stake_id::text, status FROM stake_withdrawals WHERE id = $1 FOR UPDATE`, id).Scan(&stakeID, &status)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusNotFound, "withdrawal not found")
		return "", "", false
	}
	if err != nil {
		serverError(w, err, "load withdrawal")
		return "", "", false
	}
	for _, a := range allowed {
		if status == a {
			return stakeID, status, true
		}
	}
	msg := "this withdrawal is already " + status
	if status == "pending" {
		msg = "approve this withdrawal first"
	}
	writeError(w, http.StatusConflict, msg)
	return "", "", false
}

// handleAdminWithdrawalApprove: POST /admin/withdrawals/{id}/approve. Ends the
// stake; the BDX is then sent and recorded with /paid.
func (s *Server) handleAdminWithdrawalApprove(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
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
	stakeID, _, ok := lockWithdrawal(w, r, tx, id, "pending")
	if !ok {
		return
	}
	reason, err := endStakeEarly(ctx, tx, stakeID, id)
	if errors.Is(err, errPriceUnavailable) {
		writePriceError(w, err)
		return
	}
	if err != nil {
		serverError(w, err, "end stake")
		return
	}
	if reason != "" {
		writeError(w, http.StatusConflict, reason)
		return
	}
	if _, err := tx.Exec(ctx, `UPDATE stake_withdrawals SET status = 'approved', approved_at = now(), approved_by = $2 WHERE id = $1`, id, actor); err != nil {
		serverError(w, err, "approve withdrawal")
		return
	}
	if err := tx.Commit(ctx); err != nil {
		serverError(w, err, "commit")
		return
	}
	s.audit(ctx, actor, "admin.withdrawal_approved", id, nil, s.clientIP(r))
	s.writeWithdrawal(w, r, http.StatusOK, id)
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
	req.TxHash = strings.TrimSpace(req.TxHash)
	if !solSignatureRe.MatchString(req.TxHash) {
		writeError(w, http.StatusBadRequest, "enter the Solana transaction signature of the "+coinSymbol+" you sent (about 88 letters and digits, copied exactly)")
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
	if _, _, ok := lockWithdrawal(w, r, tx, id, "approved"); !ok {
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
// A pending request is simply declined (the stake never stopped); an approved
// but unsent one puts the stake back to active.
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
	stakeID, prev, ok := lockWithdrawal(w, r, tx, id, "pending", "approved")
	if !ok {
		return
	}
	if _, err := tx.Exec(ctx, `UPDATE stake_withdrawals SET status = 'rejected', reject_reason = $2, decided_at = now(), decided_by = $3 WHERE id = $1`,
		id, reason, actor); err != nil {
		serverError(w, err, "reject withdrawal")
		return
	}
	if prev == "approved" { // the stake had ended: put it back
		if _, err := tx.Exec(ctx, `UPDATE stakes SET status = 'active', redeemed_at = NULL WHERE id = $1 AND status = 'withdrawn'`, stakeID); err != nil {
			serverError(w, err, "reactivate stake")
			return
		}
	}
	if err := tx.Commit(ctx); err != nil {
		serverError(w, err, "commit")
		return
	}
	s.audit(ctx, actor, "admin.withdrawal_rejected", id, req, s.clientIP(r))
	s.writeWithdrawal(w, r, http.StatusOK, id)
}
