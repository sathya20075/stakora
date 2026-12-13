package api

import (
	"net/http"
	"strings"
	"unicode/utf8"
)

// ---------- Deposit requests from a supervisor's team ----------
//
// A supervisor sees the deposit requests of the users placed directly under
// them. Approving moves the amount from the supervisor's balance to the user's;
// rejecting needs a reason the user will see.

type teamDepositRow struct {
	depositRow
	UserName string  `db:"user_name" json:"user_name"`
	Username *string `db:"username" json:"username"`
	CryptoID string  `db:"crypto_id" json:"crypto_id"`
}

// handleTeamDeposits: ?status=pending (default) | all. Also returns the
// supervisor's own balance, which is what approving draws on.
func (s *Server) handleTeamDeposits(w http.ResponseWriter, r *http.Request) {
	limit, offset := pagination(r)
	status := r.URL.Query().Get("status")
	switch status {
	case "", "pending":
		status = "pending"
	case "all":
	default:
		writeError(w, http.StatusBadRequest, "status must be pending or all")
		return
	}
	ctx := r.Context()
	me := currentUser(r).ID
	order := "d.requested_at ASC"
	if status == "all" {
		order = "d.requested_at DESC"
	}
	list, err := queryList[teamDepositRow](ctx, s.db, `
		SELECT `+depositCols+`, u.full_name AS user_name, u.username, u.crypto_id
		`+depositFrom+` JOIN users u ON u.id = d.user_id
		WHERE d.supervisor_id = $1 AND ($2 = 'all' OR d.status = $2)
		ORDER BY `+order+` LIMIT $3 OFFSET $4`, me, status, limit, offset)
	if err != nil {
		serverError(w, err, "list team deposits")
		return
	}
	var balance string
	if err := s.db.QueryRow(ctx, `
		SELECT COALESCE((SELECT balance FROM wallets WHERE user_id = $1 AND asset = $2), 0)::text`,
		me, coinSymbol).Scan(&balance); err != nil {
		serverError(w, err, "load balance")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"coin_symbol": coinSymbol, "balance": balance, "requests": list})
}

// handleTeamApproveDeposit gives the user the requested amount from the
// supervisor's own balance.
func (s *Server) handleTeamApproveDeposit(w http.ResponseWriter, r *http.Request) {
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
	userID, amount, ok := loadPendingDeposit(w, r, tx, id, me)
	if !ok {
		return
	}
	enough, err := debitWallet(ctx, tx, me, coinSymbol, amount)
	if err != nil {
		serverError(w, err, "debit supervisor")
		return
	}
	if !enough {
		writeError(w, http.StatusBadRequest, "your "+coinSymbol+" balance is too low to provide "+trimZeros(amount)+" "+coinSymbol)
		return
	}
	if err := creditWallet(ctx, tx, userID, coinSymbol, amount); err != nil {
		serverError(w, err, "credit wallet")
		return
	}
	if _, err := tx.Exec(ctx, `
		UPDATE deposits SET status = 'approved', credited_amount = amount, decided_at = now(), decided_by = $2,
		       source = 'supervisor'
		WHERE id = $1`, id, me); err != nil {
		serverError(w, err, "approve deposit")
		return
	}
	var who string
	if err := tx.QueryRow(ctx, `SELECT COALESCE('@' || username, full_name) FROM users WHERE id = $1`, userID).Scan(&who); err != nil {
		serverError(w, err, "load user")
		return
	}
	var by string
	if err := tx.QueryRow(ctx, `SELECT COALESCE('@' || username, full_name) FROM users WHERE id = $1`, me).Scan(&by); err != nil {
		serverError(w, err, "load supervisor")
		return
	}
	if err := addLedger(ctx, tx, me, coinSymbol, amount, true, depositGivenKind, &id, "Deposit provided to "+who); err != nil {
		serverError(w, err, "ledger")
		return
	}
	if err := addLedger(ctx, tx, userID, coinSymbol, amount, false, depositKind, &id, "Deposit provided by "+by); err != nil {
		serverError(w, err, "ledger")
		return
	}
	if err := tx.Commit(ctx); err != nil {
		serverError(w, err, "commit")
		return
	}
	s.audit(ctx, me, "deposit.supervisor_approve", id, map[string]string{"user_id": userID, "amount": amount}, s.clientIP(r))
	s.writeDeposit(w, r, http.StatusOK, id)
}

// handleTeamRejectDeposit declines a request from the supervisor's team.
func (s *Server) handleTeamRejectDeposit(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	var req rejectStakeReq
	if !decodeJSON(w, r, &req) {
		return
	}
	reason := strings.TrimSpace(req.Reason)
	if n := utf8.RuneCountInString(reason); n < 3 || n > 200 {
		writeError(w, http.StatusBadRequest, "please give a reason of 3-200 characters (the user will see it)")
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
	userID, amount, ok := loadPendingDeposit(w, r, tx, id, me)
	if !ok {
		return
	}
	if _, err := tx.Exec(ctx, `
		UPDATE deposits SET status = 'rejected', reject_reason = $3, decided_at = now(), decided_by = $2
		WHERE id = $1`, id, me, reason); err != nil {
		serverError(w, err, "reject deposit")
		return
	}
	if err := tx.Commit(ctx); err != nil {
		serverError(w, err, "commit")
		return
	}
	s.audit(ctx, me, "deposit.supervisor_reject", id,
		map[string]string{"user_id": userID, "amount": amount, "reason": reason}, s.clientIP(r))
	s.writeDeposit(w, r, http.StatusOK, id)
}
