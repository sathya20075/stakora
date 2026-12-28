package api

import (
	"net/http"
	"time"
)

// ---------- View Summary: the member's full history of coin movements ----------
//
// Every ledger entry of the logged-in user, newest first, with who the coins
// came from (incoming) or went to (outgoing): another member's username where
// there is one (team deposits, referral bonuses), otherwise the platform or
// staking. Filterable by balance (or the matching bonus alone), direction and
// date (India time), with totals over everything that matches, not just the page shown.
// Totals count only the platform coin (SOL); older BDX entries are listed with
// their own coin, and the 'coin_conversion' pair shows the switch from BDX.

type summaryRow struct {
	ID            int64     `json:"id"`
	CreatedAt     time.Time `json:"created_at"`
	Kind          string    `json:"kind"`
	Bucket        string    `json:"bucket"`
	Amount        string    `json:"amount"` // signed: negative = outgoing
	Asset         string    `json:"asset"`  // coin of this entry: SOL, or BDX for history before the switch
	Direction     string    `json:"direction"`
	PartyUsername *string   `json:"party_username"` // the other member, if any
	PartyLabel    string    `json:"party_label"`    // their name, or e.g. "Make A Deal", "Staking · Gold"
	Note          *string   `json:"note"`
}

// The views offered on the page: one per balance, plus the matching bonus
// (part of the Earning Balance) on its own.
var summaryViews = map[string]bool{"all": true, bucketExchange: true, bucketEarning: true, bucketReturns: true, "matching": true}

const summaryCols = `l.id, l.created_at, l.kind, l.bucket, l.amount::text AS amount, l.asset, l.note,
		       CASE WHEN l.amount < 0 THEN 'out' ELSE 'in' END AS direction,
		       CASE l.kind
		           WHEN 'deposit' THEN dby.username
		           WHEN 'deposit_provided' THEN du.username
		           WHEN 'referral_bonus' THEN ru.username
		           WHEN 'transfer_out' THEN tu.username
		           WHEN 'transfer_in' THEN tu.username
		       END AS party_username,
		       CASE
		           WHEN l.kind = 'deposit' AND dby.id IS NOT NULL THEN dby.full_name
		           WHEN l.kind = 'deposit' THEN 'Make A Deal'
		           WHEN l.kind = 'deposit_provided' THEN COALESCE(du.full_name, 'A team member')
		           WHEN l.kind = 'referral_bonus' THEN COALESCE(ru.full_name, 'A team member')
		           WHEN l.kind IN ('transfer_out', 'transfer_in') THEN COALESCE(NULLIF(btrim(COALESCE(tu.first_name, '') || ' ' || COALESCE(tu.last_name, '')), ''), tu.full_name, 'A member')
		           WHEN l.kind = 'convert_out' THEN 'Earning Balance'
		           WHEN l.kind = 'convert_in' THEN 'Exchange Balance'
		           WHEN l.kind = 'returns_convert_out' THEN 'Exchange Balance'
		           WHEN l.kind = 'returns_convert_in' THEN 'Monthly Returns'
		           WHEN l.kind = 'wallet_withdrawal' THEN 'Your wallet'
		           WHEN l.kind = 'chain_deposit' THEN 'Exchange (on-chain)'
		           WHEN l.kind IN ('stake_lock', 'stake_refund', 'stake_release') THEN 'Staking' || COALESCE(' · ' || sp.name, '')
		           WHEN l.kind = 'stake_reward' THEN 'Staking reward' || COALESCE(' · ' || sp.name, '')
		           ELSE 'Make A Deal'
		       END AS party_label`

const summaryJoins = `
	FROM ledger l
	LEFT JOIN deposits d ON d.id = l.ref_id AND l.kind IN ('deposit', 'deposit_provided')
	LEFT JOIN users dby ON dby.id = d.decided_by AND d.source = 'supervisor'
	LEFT JOIN users du ON du.id = d.user_id
	LEFT JOIN referral_bonuses rb ON rb.stake_id = l.ref_id AND l.kind = 'referral_bonus'
	LEFT JOIN users ru ON ru.id = rb.referred_id
	LEFT JOIN stakes st ON st.id = l.ref_id AND l.kind IN ('stake_lock', 'stake_refund', 'stake_release', 'stake_reward')
	LEFT JOIN staking_plans sp ON sp.id = st.plan_id
	LEFT JOIN coin_transfers ct ON ct.id = l.ref_id AND l.kind IN ('transfer_out', 'transfer_in')
	LEFT JOIN users tu ON tu.id = CASE WHEN l.kind = 'transfer_out' THEN ct.receiver_id ELSE ct.sender_id END`

const summaryFrom = summaryJoins + `
	WHERE l.user_id = $1
	  AND ($2 = 'all' OR ($2 = 'matching' AND l.kind = 'matching_bonus') OR l.bucket = $2)
	  AND ($3 = 'all' OR ($3 = 'in' AND l.amount > 0) OR ($3 = 'out' AND l.amount < 0))
	  AND ($4::date IS NULL OR l.created_at >= $4::date::timestamp AT TIME ZONE 'Asia/Kolkata')
	  AND ($5::date IS NULL OR l.created_at < ($5::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')`

func (s *Server) handleMySummary(w http.ResponseWriter, r *http.Request) {
	qs := r.URL.Query()
	view := qs.Get("view")
	if view == "" {
		view = "all"
	}
	if !summaryViews[view] {
		writeError(w, http.StatusBadRequest, "view must be all, exchange, earning, returns or matching")
		return
	}
	dir := qs.Get("direction")
	if dir == "" {
		dir = "all"
	}
	if dir != "all" && dir != "in" && dir != "out" {
		writeError(w, http.StatusBadRequest, "direction must be all, in or out")
		return
	}
	dates, ok := dateRange(w, r)
	if !ok {
		return
	}
	limit, offset := exportPagination(r)
	ctx := r.Context()
	args := []any{currentUser(r).ID, view, dir, dates[0], dates[1]}

	list, err := queryList[summaryRow](ctx, s.db, `
		SELECT `+summaryCols+`
		`+summaryFrom+`
		ORDER BY l.id DESC LIMIT $6 OFFSET $7`, append(args, limit, offset)...)
	if err != nil {
		serverError(w, err, "summary")
		return
	}

	var count int
	var totalIn, totalOut string
	if err := s.db.QueryRow(ctx, `
		SELECT count(*),
		       COALESCE(SUM(l.amount) FILTER (WHERE l.amount > 0 AND l.asset = $6), 0)::text,
		       COALESCE(-SUM(l.amount) FILTER (WHERE l.amount < 0 AND l.asset = $6), 0)::text
		`+summaryFrom, append(args, coinSymbol)...).Scan(&count, &totalIn, &totalOut); err != nil {
		serverError(w, err, "summary totals")
		return
	}
	for i := range list {
		list[i].Amount = trimZeros(list[i].Amount)
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"entries": list, "count": count, "coin_symbol": coinSymbol,
		"totals": map[string]string{"in": trimZeros(totalIn), "out": trimZeros(totalOut)},
	})
}
