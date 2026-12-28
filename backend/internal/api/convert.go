package api

import (
	"net/http"
	"strings"
)

// ---------- Conversions between a member's own balances ----------
//
// Exchange -> Earning: Super Admin only (the route is behind requireSuperAdmin;
// admins and members get 403). Ledger: convert_out / convert_in.
//
// Monthly Returns -> Exchange: every member. Monthly Returns can't be withdrawn
// directly; once converted they are withdrawn like any Exchange Balance coins,
// and the withdrawal fee is charged then, not here. Ledger:
// returns_convert_out / returns_convert_in.
//
// Both sides change in one database transaction, with a ledger row for each.

type convertReq struct {
	Amount string `json:"amount"`
}

// handleConvertToEarning: POST /api/me/convert-to-earning
func (s *Server) handleConvertToEarning(w http.ResponseWriter, r *http.Request) {
	s.convertBuckets(w, r, bucketExchange, bucketEarning, "convert", "wallet.convert_to_earning")
}

// handleConvertReturns: POST /api/me/convert-returns
func (s *Server) handleConvertReturns(w http.ResponseWriter, r *http.Request) {
	s.convertBuckets(w, r, bucketReturns, bucketExchange, "returns_convert", "wallet.convert_returns")
}

func (s *Server) convertBuckets(w http.ResponseWriter, r *http.Request, from, to, kind, action string) {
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
	ok, err := debitBucket(ctx, tx, me, coinSymbol, from, amount)
	if err != nil {
		serverError(w, err, "debit")
		return
	}
	if !ok {
		bal, err := s.bucketBalance(ctx, tx, me, from)
		if err != nil {
			serverError(w, err, "balance")
			return
		}
		writeError(w, http.StatusBadRequest, "your "+bucketTitle(from)+" is "+bal+" "+coinSymbol+"; you can't convert more than that")
		return
	}
	if err := creditBucket(ctx, tx, me, coinSymbol, to, amount); err != nil {
		serverError(w, err, "credit")
		return
	}
	if err := addLedgerBucket(ctx, tx, me, coinSymbol, from, amount, true, kind+"_out", nil, ""); err != nil {
		serverError(w, err, "ledger out")
		return
	}
	if err := addLedgerBucket(ctx, tx, me, coinSymbol, to, amount, false, kind+"_in", nil, ""); err != nil {
		serverError(w, err, "ledger in")
		return
	}
	bal := map[string]string{}
	for _, b := range []string{bucketExchange, bucketEarning, bucketReturns} {
		if bal[b], err = s.bucketBalance(ctx, tx, me, b); err != nil {
			serverError(w, err, "balance")
			return
		}
	}
	if err := tx.Commit(ctx); err != nil {
		serverError(w, err, "commit")
		return
	}
	s.audit(ctx, me, action, me, map[string]any{"amount": amount, "asset": coinSymbol}, s.clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{
		"amount": amount, "exchange_balance": bal[bucketExchange], "earning_balance": bal[bucketEarning],
		"returns_balance": bal[bucketReturns], "coin_symbol": coinSymbol,
	})
}
