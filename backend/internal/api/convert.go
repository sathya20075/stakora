package api

import (
	"net/http"
	"strings"
)

// ---------- Exchange Balance -> Earning Balance (Super Admin only) ----------
//
// The Super Admin moves coins from their own Exchange Balance to their own
// Earning Balance. The route is behind requireSuperAdmin: admins and members
// get 403. Both sides change in one database transaction, with a ledger row
// for each (convert_out / convert_in).

type convertReq struct {
	Amount string `json:"amount"`
}

// handleConvertToEarning: POST /api/me/convert-to-earning
func (s *Server) handleConvertToEarning(w http.ResponseWriter, r *http.Request) {
	var req convertReq
	if !decodeJSON(w, r, &req) {
		return
	}
	amount := strings.TrimSpace(req.Amount)
	if !positiveAmount(amount) {
		writeError(w, http.StatusBadRequest, "amount must be a positive number with up to 8 decimals")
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
	ok, err := debitBucket(ctx, tx, me, coinSymbol, bucketExchange, amount)
	if err != nil {
		serverError(w, err, "debit exchange")
		return
	}
	if !ok {
		bal, err := s.bucketBalance(ctx, tx, me, bucketExchange)
		if err != nil {
			serverError(w, err, "balance")
			return
		}
		writeError(w, http.StatusBadRequest, "your Exchange Balance is "+bal+" "+coinSymbol+"; you can't convert more than that")
		return
	}
	if err := creditBucket(ctx, tx, me, coinSymbol, bucketEarning, amount); err != nil {
		serverError(w, err, "credit earning")
		return
	}
	if err := addLedgerBucket(ctx, tx, me, coinSymbol, bucketExchange, amount, true, "convert_out", nil, ""); err != nil {
		serverError(w, err, "ledger exchange")
		return
	}
	if err := addLedgerBucket(ctx, tx, me, coinSymbol, bucketEarning, amount, false, "convert_in", nil, ""); err != nil {
		serverError(w, err, "ledger earning")
		return
	}
	exchange, err := s.bucketBalance(ctx, tx, me, bucketExchange)
	if err != nil {
		serverError(w, err, "balance")
		return
	}
	earning, err := s.bucketBalance(ctx, tx, me, bucketEarning)
	if err != nil {
		serverError(w, err, "balance")
		return
	}
	if err := tx.Commit(ctx); err != nil {
		serverError(w, err, "commit")
		return
	}
	s.audit(ctx, me, "wallet.convert_to_earning", me, map[string]any{"amount": amount, "asset": coinSymbol}, s.clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{
		"amount": amount, "exchange_balance": exchange, "earning_balance": earning, "coin_symbol": coinSymbol,
	})
}
