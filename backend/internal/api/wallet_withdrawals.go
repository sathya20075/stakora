package api

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"

	"makeadeal/internal/mail"
)

// ---------- Coin Withdrawal: Exchange Balance -> the member's own wallet ----------
//
//  1. The member gives their address, network and amount, and confirms with the
//     transaction password and a 6-digit code emailed for that address and
//     amount. The amount leaves the Exchange Balance at once ("pending").
//  2. An admin takes the request ("processing"), so no two admins send the same
//     one, and sends the net amount from Make A Deal's wallet.
//  3. The admin records the Transaction ID ("approved"), or marks it "failed"
//     with a reason, which returns the whole amount, fee included.
//
// The member is told the result by email and by a notice in the app. While a
// request is pending they can cancel it. Only the Exchange Balance can be
// withdrawn; other balances never leave through here.

const (
	walletFeePercent  = "0.25" // of the amount; kept by the platform
	walletMinAmount   = "0.01"
	walletMaxOpen     = 5 // requests one member may have waiting
	walletNetwork     = "solana"
	walletNetworkName = "Solana (SOL)"
	otpPurposeWallet  = "withdrawal"
	walletEmailOffMsg = "email codes aren't available yet, so withdrawals are switched off; please contact your admin"
)

type walletWithdrawalRow struct {
	ID           string     `db:"id" json:"id"`
	Network      string     `db:"network" json:"network"`
	ToAddress    string     `db:"to_address" json:"to_address"`
	Amount       string     `db:"amount" json:"amount"`
	FeePercent   string     `db:"fee_percent" json:"fee_percent"`
	Fee          string     `db:"fee" json:"fee"`
	NetAmount    string     `db:"net_amount" json:"net_amount"`
	Status       string     `db:"status" json:"status"`
	RequestedAt  time.Time  `db:"requested_at" json:"requested_at"`
	ProcessingAt *time.Time `db:"processing_at" json:"processing_at"`
	DecidedAt    *time.Time `db:"decided_at" json:"decided_at"`
	TxHash       *string    `db:"tx_hash" json:"tx_hash"`
	FailReason   *string    `db:"fail_reason" json:"fail_reason"`
}

const walletCols = `w.id::text AS id, w.network, w.to_address, trim_scale(w.amount)::text AS amount,
	trim_scale(w.fee_percent)::text AS fee_percent, trim_scale(w.fee)::text AS fee, trim_scale(w.net_amount)::text AS net_amount,
	w.status, w.requested_at, w.processing_at, w.decided_at, w.tx_hash, w.fail_reason`

type walletReq struct {
	Network     string `json:"network"`
	Address     string `json:"address"`
	Amount      string `json:"amount"`
	TxnPassword string `json:"txn_password,omitempty"`
	Code        string `json:"code,omitempty"`
}

type walletQuote struct{ amount, fee, net string }

// ownAddress reports whether address belongs to Make A Deal itself: coins
// withdrawn must leave it.
func ownAddress(ctx context.Context, q dbtx, address string) (bool, error) {
	st, err := loadDepositSetting(ctx, q)
	if err != nil {
		return false, err
	}
	var ours bool
	err = q.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM users WHERE bdx_deposit_address = $1)`, address).Scan(&ours)
	return ours || address == st.Address, err
}

const ownAddressMsg = "that is a Make A Deal deposit address; enter your own wallet or exchange address"

// prepareWalletWithdrawal checks the request (not the balance) and works out the
// fee. msg is a member-facing problem.
func (s *Server) prepareWalletWithdrawal(ctx context.Context, req *walletReq) (qt walletQuote, msg string, err error) {
	if req.Network == "" {
		req.Network = walletNetwork
	}
	if req.Network != walletNetwork {
		return qt, "withdrawals are only possible on the " + walletNetworkName + " network", nil
	}
	req.Address = strings.TrimSpace(req.Address)
	if !solAddressRe.MatchString(req.Address) {
		return qt, "enter a valid Solana address (32 to 44 letters and digits, copied exactly)", nil
	}
	amount := strings.TrimSpace(req.Amount)
	if !positiveAmount(amount) {
		return qt, "enter the number of coins to withdraw (up to 8 decimals)", nil
	}
	ours, err := ownAddress(ctx, s.db, req.Address)
	if err != nil {
		return qt, "", err
	}
	if ours {
		return qt, ownAddressMsg, nil
	}
	var tooSmall bool
	if err := s.db.QueryRow(ctx, `
		SELECT trim_scale(a.v)::text, trim_scale(f.v)::text, trim_scale(a.v - f.v)::text, a.v < $3::numeric
		FROM (SELECT $1::numeric AS v) a CROSS JOIN LATERAL (SELECT ROUND(a.v * $2::numeric / 100, 8) AS v) f`,
		amount, walletFeePercent, walletMinAmount).Scan(&qt.amount, &qt.fee, &qt.net, &tooSmall); err != nil {
		return qt, "", err
	}
	if tooSmall {
		return qt, "the smallest withdrawal is " + walletMinAmount + " " + coinSymbol, nil
	}
	return qt, "", nil
}

func walletOverMsg(bal string) string {
	return "your Exchange Balance is " + bal + " " + coinSymbol + "; you can't withdraw more than that"
}

// handleMyWalletWithdrawals: GET /api/me/wallet-withdrawals. The member's
// requests, and everything the form needs.
func (s *Server) handleMyWalletWithdrawals(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	me := currentUser(r).ID
	limit, offset := pagination(r)
	list, err := queryList[walletWithdrawalRow](ctx, s.db, `SELECT `+walletCols+` FROM wallet_withdrawals w
		WHERE w.user_id = $1 ORDER BY w.requested_at DESC, w.id LIMIT $2 OFFSET $3`, me, limit, offset)
	if err != nil {
		serverError(w, err, "list wallet withdrawals")
		return
	}
	var hasTxn bool
	var lockedUntil *time.Time
	var email string
	if err := s.db.QueryRow(ctx, `
		SELECT txn_password_hash IS NOT NULL, CASE WHEN txn_locked_until > now() THEN txn_locked_until END, email
		FROM users WHERE id = $1`, me).Scan(&hasTxn, &lockedUntil, &email); err != nil {
		serverError(w, err, "withdrawal settings")
		return
	}
	bal, err := s.exchangeBalance(ctx, s.db, me)
	if err != nil {
		serverError(w, err, "balance")
		return
	}
	returns, err := s.bucketBalance(ctx, s.db, me, bucketReturns) // convertible to Exchange, not withdrawable
	if err != nil {
		serverError(w, err, "balance")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"withdrawals": list, "exchange_balance": bal, "returns_balance": returns, "coin_symbol": coinSymbol,
		"fee_percent": walletFeePercent, "min_amount": walletMinAmount,
		"networks":         []map[string]string{{"id": walletNetwork, "name": walletNetworkName}},
		"has_txn_password": hasTxn, "locked_until": lockedUntil,
		"email_codes": s.mail.Enabled(), "email_hint": maskEmail(email),
	})
}

// handleWalletWithdrawalOTP: POST /api/me/wallet-withdrawals/otp emails the code.
func (s *Server) handleWalletWithdrawalOTP(w http.ResponseWriter, r *http.Request) {
	var req walletReq
	if !decodeJSON(w, r, &req) {
		return
	}
	if !s.mail.Enabled() {
		writeError(w, http.StatusServiceUnavailable, walletEmailOffMsg)
		return
	}
	ctx := r.Context()
	me := currentUser(r).ID
	qt, msg, err := s.prepareWalletWithdrawal(ctx, &req)
	if err != nil {
		serverError(w, err, "prepare withdrawal")
		return
	}
	if msg != "" {
		writeError(w, http.StatusBadRequest, msg)
		return
	}
	var email string
	var hasTxn bool
	if err := s.db.QueryRow(ctx, `SELECT email, txn_password_hash IS NOT NULL FROM users WHERE id = $1`, me).Scan(&email, &hasTxn); err != nil {
		serverError(w, err, "load user")
		return
	}
	if !hasTxn {
		writeError(w, http.StatusBadRequest, txnNotSetMsg)
		return
	}
	bal, err := s.exchangeBalance(ctx, s.db, me)
	if err != nil {
		serverError(w, err, "balance")
		return
	}
	var short bool
	if err := s.db.QueryRow(ctx, `SELECT $1::numeric > $2::numeric`, qt.amount, bal).Scan(&short); err != nil {
		serverError(w, err, "compare")
		return
	}
	if short {
		writeError(w, http.StatusBadRequest, walletOverMsg(bal))
		return
	}
	code, err := s.issueOTP(ctx, r, me, otpPurposeWallet, otpFor{amount: &qt.amount, address: &req.Address})
	if errors.Is(err, errOTPLimited) {
		writeError(w, http.StatusTooManyRequests, "please wait a moment before asking for another code")
		return
	}
	if err != nil {
		serverError(w, err, "issue code")
		return
	}
	if !s.sendCodeNow(ctx, me, otpPurposeWallet, email, "Your Make A Deal withdrawal code", mail.Message{
		Title: "Your withdrawal code",
		Intro: "Use this code to withdraw " + qt.amount + " " + coinSymbol + " from your Exchange Balance. After the " +
			walletFeePercent + "% fee, " + qt.net + " " + coinSymbol + " will be sent to " + req.Address + ":",
		Code:   code,
		Expiry: "It expires in 10 minutes and works only for this address and amount.",
		Warning: "If you didn't start this withdrawal, don't share the code with anyone, change your " +
			"passwords and tell your admin.",
	}) {
		writeError(w, http.StatusBadGateway, errCodeEmailMsg)
		return
	}
	s.audit(ctx, me, "wallet_withdrawal.code_sent", me, map[string]any{"amount": qt.amount, "address": req.Address}, s.clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{
		"ok": true, "sent_to": maskEmail(email), "expires_in_minutes": int(otpTTL.Minutes()),
		"amount": qt.amount, "fee": qt.fee, "net_amount": qt.net,
	})
}

// handleCreateWalletWithdrawal: POST /api/me/wallet-withdrawals.
func (s *Server) handleCreateWalletWithdrawal(w http.ResponseWriter, r *http.Request) {
	var req walletReq
	if !decodeJSON(w, r, &req) {
		return
	}
	ctx := r.Context()
	me := currentUser(r).ID
	ip := s.clientIP(r)
	qt, msg, err := s.prepareWalletWithdrawal(ctx, &req)
	if err != nil {
		serverError(w, err, "prepare withdrawal")
		return
	}
	if msg != "" {
		writeError(w, http.StatusBadRequest, msg)
		return
	}
	code := cleanCode(req.Code)
	if !validCode(code) {
		writeError(w, http.StatusBadRequest, "enter the 6-digit code we emailed you")
		return
	}
	if msg, err := s.checkTxnPassword(ctx, me, req.TxnPassword); err != nil {
		serverError(w, err, "transaction password")
		return
	} else if msg != "" {
		s.audit(ctx, me, "wallet_withdrawal.bad_txn_password", me, nil, ip)
		writeError(w, http.StatusBadRequest, msg)
		return
	}
	tx, err := s.db.Begin(ctx)
	if err != nil {
		serverError(w, err, "begin tx")
		return
	}
	defer tx.Rollback(ctx)
	// One at a time per member, so the limit below can't be passed by two requests at once.
	if _, err := tx.Exec(ctx, `SELECT 1 FROM users WHERE id = $1 FOR NO KEY UPDATE`, me); err != nil {
		serverError(w, err, "lock user")
		return
	}
	var open int
	if err := tx.QueryRow(ctx, `SELECT count(*) FROM wallet_withdrawals WHERE user_id = $1 AND status IN ('pending', 'processing')`, me).Scan(&open); err != nil {
		serverError(w, err, "count withdrawals")
		return
	}
	if open >= walletMaxOpen {
		writeError(w, http.StatusBadRequest, "you already have 5 withdrawals waiting; please wait until one is processed")
		return
	}
	if msg, err := s.checkOTP(ctx, tx, me, otpPurposeWallet, code, otpFor{amount: &qt.amount, address: &req.Address}); err != nil {
		serverError(w, err, "check code")
		return
	} else if msg != "" {
		s.audit(ctx, me, "wallet_withdrawal.bad_code", me, nil, ip)
		writeError(w, http.StatusBadRequest, msg)
		return
	}
	ok, err := debitWallet(ctx, tx, me, coinSymbol, qt.amount)
	if err != nil {
		serverError(w, err, "debit")
		return
	}
	if !ok {
		bal, err := s.exchangeBalance(ctx, tx, me)
		if err != nil {
			serverError(w, err, "balance")
			return
		}
		writeError(w, http.StatusBadRequest, walletOverMsg(bal))
		return
	}
	var id string
	if err := tx.QueryRow(ctx, `
		INSERT INTO wallet_withdrawals (user_id, asset, network, to_address, amount, fee_percent, fee, net_amount)
		VALUES ($1, $2, $3, $4, $5::numeric, $6::numeric, $7::numeric, $8::numeric) RETURNING id::text`,
		me, coinSymbol, req.Network, req.Address, qt.amount, walletFeePercent, qt.fee, qt.net).Scan(&id); err != nil {
		serverError(w, err, "create withdrawal")
		return
	}
	if err := addLedger(ctx, tx, me, coinSymbol, qt.amount, true, "wallet_withdrawal", &id,
		"To "+req.Address+" (fee "+qt.fee+" "+coinSymbol+")"); err != nil {
		serverError(w, err, "ledger")
		return
	}
	if err := tx.Commit(ctx); err != nil {
		serverError(w, err, "commit")
		return
	}
	s.audit(ctx, me, "wallet_withdrawal.requested", id, map[string]any{"amount": qt.amount, "fee": qt.fee, "address": req.Address}, ip)
	s.writeWalletWithdrawal(w, r, http.StatusCreated, id)
}

func (s *Server) writeWalletWithdrawal(w http.ResponseWriter, r *http.Request, status int, id string) {
	list, err := queryList[walletWithdrawalRow](r.Context(), s.db, `SELECT `+walletCols+` FROM wallet_withdrawals w WHERE w.id = $1`, id)
	if err != nil || len(list) == 0 {
		serverError(w, err, "load wallet withdrawal")
		return
	}
	writeJSON(w, status, list[0])
}

// returnWalletWithdrawal gives the whole amount back to the member.
func returnWalletWithdrawal(ctx context.Context, tx pgx.Tx, id, note string) error {
	var userID, asset, amount string
	if err := tx.QueryRow(ctx, `SELECT user_id::text, asset, amount::text FROM wallet_withdrawals WHERE id = $1`, id).Scan(&userID, &asset, &amount); err != nil {
		return err
	}
	if err := creditWallet(ctx, tx, userID, asset, amount); err != nil {
		return err
	}
	return addLedger(ctx, tx, userID, asset, amount, false, "wallet_withdrawal_return", &id, note)
}

// handleCancelWalletWithdrawal: POST /api/me/wallet-withdrawals/{id}/cancel,
// only until an admin starts processing it.
func (s *Server) handleCancelWalletWithdrawal(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	me := currentUser(r).ID
	tx, err := s.db.Begin(ctx)
	if err != nil {
		serverError(w, err, "begin tx")
		return
	}
	defer tx.Rollback(ctx)
	tag, err := tx.Exec(ctx, `
		UPDATE wallet_withdrawals SET status = 'cancelled', decided_at = now(), seen_at = now()
		WHERE id = $1 AND user_id = $2 AND status = 'pending'`, id, me)
	if err != nil {
		serverError(w, err, "cancel wallet withdrawal")
		return
	}
	if tag.RowsAffected() == 0 {
		writeError(w, http.StatusConflict, "this withdrawal can't be cancelled any more")
		return
	}
	if err := returnWalletWithdrawal(ctx, tx, id, "Withdrawal cancelled"); err != nil {
		serverError(w, err, "return coins")
		return
	}
	if err := tx.Commit(ctx); err != nil {
		serverError(w, err, "commit")
		return
	}
	s.audit(ctx, me, "wallet_withdrawal.cancelled", id, nil, s.clientIP(r))
	s.writeWalletWithdrawal(w, r, http.StatusOK, id)
}

// handleWalletWithdrawalUpdates: GET /api/me/wallet-withdrawals/updates. Results
// the member hasn't closed yet, for the notice shown on every page.
func (s *Server) handleWalletWithdrawalUpdates(w http.ResponseWriter, r *http.Request) {
	list, err := queryList[walletWithdrawalRow](r.Context(), s.db, `SELECT `+walletCols+` FROM wallet_withdrawals w
		WHERE w.user_id = $1 AND w.status IN ('approved', 'failed') AND w.seen_at IS NULL ORDER BY w.decided_at DESC LIMIT 5`, currentUser(r).ID)
	if err != nil {
		serverError(w, err, "withdrawal updates")
		return
	}
	writeJSON(w, http.StatusOK, list)
}

// handleWalletWithdrawalSeen: POST /api/me/wallet-withdrawals/{id}/seen closes the notice.
func (s *Server) handleWalletWithdrawalSeen(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	if _, err := s.db.Exec(r.Context(), `
		UPDATE wallet_withdrawals SET seen_at = now()
		WHERE id = $1 AND user_id = $2 AND status IN ('approved', 'failed') AND seen_at IS NULL`, id, currentUser(r).ID); err != nil {
		serverError(w, err, "withdrawal seen")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

// ---------- admin ----------

type adminWalletWithdrawalRow struct {
	walletWithdrawalRow
	UserID       string  `db:"user_id" json:"user_id"`
	UserName     string  `db:"user_name" json:"user_name"`
	Username     *string `db:"username" json:"username"`
	CryptoID     *string `db:"crypto_id" json:"crypto_id"`
	Email        string  `db:"email" json:"email"`
	UserStatus   string  `db:"user_status" json:"user_status"`
	ProcessingBy *string `db:"processing_by" json:"processing_by"`
	DecidedBy    *string `db:"decided_by" json:"decided_by"`
}

// handleAdminWalletWithdrawals: GET /api/admin/wallet-withdrawals
// ?status=open (default: pending and processing) | approved | failed | cancelled | all, ?q= search.
func (s *Server) handleAdminWalletWithdrawals(w http.ResponseWriter, r *http.Request) {
	limit, offset := pagination(r)
	status := r.URL.Query().Get("status")
	switch status {
	case "":
		status = "open"
	case "open", "pending", "processing", "approved", "failed", "cancelled", "all":
	default:
		writeError(w, http.StatusBadRequest, "status must be open, pending, processing, approved, failed, cancelled or all")
		return
	}
	q := strings.TrimPrefix(strings.TrimSpace(r.URL.Query().Get("q")), "@")
	if len(q) > 100 {
		q = strings.ToValidUTF8(q[:100], "")
	}
	order := "w.requested_at ASC" // the queue: oldest first
	if status != "open" && status != "pending" && status != "processing" {
		order = "COALESCE(w.decided_at, w.requested_at) DESC"
	}
	list, err := queryList[adminWalletWithdrawalRow](r.Context(), s.db, `
		SELECT `+walletCols+`, u.id::text AS user_id, u.full_name AS user_name, u.username, u.crypto_id, u.email,
		       u.status AS user_status, pb.username AS processing_by, dd.username AS decided_by
		FROM wallet_withdrawals w JOIN users u ON u.id = w.user_id
		LEFT JOIN users pb ON pb.id = w.processing_by LEFT JOIN users dd ON dd.id = w.decided_by
		WHERE ($1 = 'all' OR w.status = $1 OR ($1 = 'open' AND w.status IN ('pending', 'processing')))
		  AND ($2 = '' OR u.full_name ILIKE $3 OR u.username ILIKE $3 OR u.email ILIKE $3 OR u.crypto_id ILIKE $3
		       OR w.tx_hash ILIKE $3 OR w.to_address ILIKE $3)
		ORDER BY `+order+`, w.id LIMIT $4 OFFSET $5`, status, q, "%"+escapeLike(q)+"%", limit, offset)
	if err != nil {
		serverError(w, err, "list wallet withdrawals")
		return
	}
	writeJSON(w, http.StatusOK, list)
}

// lockWalletWithdrawal locks a request in one of the given statuses; otherwise
// it answers 404 or 409 and returns false.
func lockWalletWithdrawal(w http.ResponseWriter, r *http.Request, tx pgx.Tx, id string, allowed ...string) bool {
	var status string
	var by *string
	err := tx.QueryRow(r.Context(), `
		SELECT w.status, u.username FROM wallet_withdrawals w LEFT JOIN users u ON u.id = COALESCE(w.decided_by, w.processing_by)
		WHERE w.id = $1 FOR UPDATE OF w`, id).Scan(&status, &by)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusNotFound, "withdrawal not found")
		return false
	}
	if err != nil {
		serverError(w, err, "load wallet withdrawal")
		return false
	}
	for _, a := range allowed {
		if status == a {
			return true
		}
	}
	msg := "this withdrawal is already " + status
	if by != nil {
		msg += " by @" + *by
	}
	if status == "pending" {
		msg = "press Start processing first, so no other admin sends it too"
	}
	writeError(w, http.StatusConflict, msg)
	return false
}

// decideWalletWithdrawal runs one admin step on a locked request in a transaction.
func (s *Server) decideWalletWithdrawal(w http.ResponseWriter, r *http.Request, id, action string, detail any, step func(tx pgx.Tx, actor string) error, from ...string) bool {
	ctx := r.Context()
	actor := currentUser(r).ID
	tx, err := s.db.Begin(ctx)
	if err != nil {
		serverError(w, err, "begin tx")
		return false
	}
	defer tx.Rollback(ctx)
	if !lockWalletWithdrawal(w, r, tx, id, from...) {
		return false
	}
	err = step(tx, actor)
	if isUniqueViolation(err) || errors.Is(err, errTxHashUsed) {
		writeError(w, http.StatusConflict, "that Transaction ID is already recorded for another withdrawal")
		return false
	}
	if err != nil {
		serverError(w, err, action)
		return false
	}
	if err := tx.Commit(ctx); err != nil {
		serverError(w, err, "commit")
		return false
	}
	s.audit(ctx, actor, "admin.wallet_withdrawal_"+action, id, detail, s.clientIP(r))
	s.writeWalletWithdrawal(w, r, http.StatusOK, id)
	return true
}

var errTxHashUsed = errors.New("transaction hash already used")

// handleAdminWalletProcessing: POST /api/admin/wallet-withdrawals/{id}/processing.
func (s *Server) handleAdminWalletProcessing(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	s.decideWalletWithdrawal(w, r, id, "processing", nil, func(tx pgx.Tx, actor string) error {
		_, err := tx.Exec(r.Context(), `UPDATE wallet_withdrawals SET status = 'processing', processing_at = now(), processing_by = $2 WHERE id = $1`, id, actor)
		return err
	}, "pending")
}

// handleAdminWalletApprove: POST /api/admin/wallet-withdrawals/{id}/approve {tx_hash},
// after sending the net amount.
func (s *Server) handleAdminWalletApprove(w http.ResponseWriter, r *http.Request) {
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
		writeError(w, http.StatusBadRequest, "paste the Transaction ID of the "+coinSymbol+" you sent (about 88 letters and digits, copied exactly)")
		return
	}
	if s.decideWalletWithdrawal(w, r, id, "approved", req, func(tx pgx.Tx, actor string) error {
		ctx := r.Context()
		var used bool // one payment settles one request, of either kind
		if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM stake_withdrawals WHERE tx_hash = $1)`, req.TxHash).Scan(&used); err != nil {
			return err
		}
		if used {
			return errTxHashUsed
		}
		_, err := tx.Exec(ctx, `UPDATE wallet_withdrawals SET status = 'approved', tx_hash = $2, decided_at = now(), decided_by = $3 WHERE id = $1`, id, req.TxHash, actor)
		return err
	}, "processing") {
		s.notifyWalletWithdrawal(id)
	}
}

// handleAdminWalletFail: POST /api/admin/wallet-withdrawals/{id}/fail {reason}
// returns the whole amount to the member.
func (s *Server) handleAdminWalletFail(w http.ResponseWriter, r *http.Request) {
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
	req.Reason = strings.TrimSpace(req.Reason)
	if n := utf8.RuneCountInString(req.Reason); n < 3 || n > 200 {
		writeError(w, http.StatusBadRequest, "please give a reason of 3-200 characters (the user will see it)")
		return
	}
	if s.decideWalletWithdrawal(w, r, id, "failed", req, func(tx pgx.Tx, actor string) error {
		if _, err := tx.Exec(r.Context(), `UPDATE wallet_withdrawals SET status = 'failed', fail_reason = $2, decided_at = now(), decided_by = $3 WHERE id = $1`, id, req.Reason, actor); err != nil {
			return err
		}
		return returnWalletWithdrawal(r.Context(), tx, id, "Withdrawal failed: "+req.Reason)
	}, "pending", "processing") {
		s.notifyWalletWithdrawal(id)
	}
}

// notifyWalletWithdrawal emails the member the result (the app shows it too).
func (s *Server) notifyWalletWithdrawal(id string) {
	if !s.mail.Enabled() {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	var userID, email, name, status, amount, fee, net, address string
	var tx, reason *string
	if err := s.db.QueryRow(ctx, `
		SELECT u.id::text, u.email, COALESCE(u.first_name, ''), w.status, trim_scale(w.amount)::text, trim_scale(w.fee)::text,
		       trim_scale(w.net_amount)::text, w.to_address, w.tx_hash, w.fail_reason
		FROM wallet_withdrawals w JOIN users u ON u.id = w.user_id WHERE w.id = $1`, id).
		Scan(&userID, &email, &name, &status, &amount, &fee, &net, &address, &tx, &reason); err != nil {
		slog.Error("withdrawal email", "id", id, "err", err)
		return
	}
	const notYou = "If you didn't ask for this withdrawal, change your passwords now and tell your admin."
	switch {
	case status == "approved" && tx != nil:
		s.sendCodeEmail(userID, email, "Withdrawal processed", mail.Message{
			Title: "Withdrawal processed", Hello: name,
			Intro: net + " " + coinSymbol + " was sent to " + address + " on the " + walletNetworkName + " network. You withdrew " +
				amount + " " + coinSymbol + "; the fee was " + fee + " " + coinSymbol + ".",
			Expiry:  "Transaction ID: " + *tx,
			Warning: notYou,
		})
	case status == "failed" && reason != nil:
		s.sendCodeEmail(userID, email, "Withdrawal failed", mail.Message{
			Title: "Withdrawal failed", Hello: name,
			Intro:   "Your withdrawal of " + amount + " " + coinSymbol + " could not be completed. The full amount, including the fee, is back in your Exchange Balance.",
			Expiry:  "Reason: " + *reason,
			Warning: notYou,
		})
	}
}
