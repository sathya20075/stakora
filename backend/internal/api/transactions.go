package api

import (
	"net/http"
	"strings"
	"time"
)

// ---------- Admin transaction log ----------
//
// One list of every user's deposits and withdrawals, newest first:
//
//   deposit_request       a deposit requested from a supervisor/admin (manual flow)
//   chain_deposit         BDX received at the user's own on-chain address (before the switch to SOL)
//   admin_credit / _debit a manual balance change by an admin (e.g. crediting
//                         coins that arrived at the central address)
//   emergency_withdrawal  an early end of a stake, paid out to the user's address
//   wallet_withdrawal     coins sent from the Exchange Balance to the user's own wallet
//   member_transfer       Coin Transfer between two members (user = sender,
//                         via = receiver); direction "transfer", left out of totals
//
// direction is "in" (into a user's balance) or "out" (leaving it / Make A Deal).
// "done" marks the ones that actually moved coins: approved/credited/paid.
// Each row carries its coin (asset); totals count only the platform coin.

type txLogRow struct {
	ID          string     `db:"id" json:"id"`
	Kind        string     `db:"kind" json:"kind"`
	Direction   string     `db:"direction" json:"direction"`
	Status      string     `db:"status" json:"status"`
	Done        bool       `db:"done" json:"done"`
	Amount      string     `db:"amount" json:"amount"` // in Asset
	Fee         *string    `db:"fee" json:"fee"`       // deducted (withdrawals), in Asset
	Asset       string     `db:"asset" json:"asset"`   // SOL, or BDX before the switch
	USDTAmount  *string    `db:"usdt_amount" json:"usdt_amount"`
	Bucket      *string    `db:"bucket" json:"bucket"`       // balance affected (admin changes)
	Reference   *string    `db:"reference" json:"reference"` // tx hash
	Address     *string    `db:"address" json:"address"`     // on-chain address involved
	Via         *string    `db:"via" json:"via"`             // supervisor username / source
	Note        *string    `db:"note" json:"note"`
	CreatedAt   time.Time  `db:"created_at" json:"created_at"`
	CompletedAt *time.Time `db:"completed_at" json:"completed_at"`
	UserID      string     `db:"user_id" json:"user_id"`
	UserName    string     `db:"user_name" json:"user_name"`
	Username    *string    `db:"username" json:"username"`
	CryptoID    *string    `db:"crypto_id" json:"crypto_id"`
	Email       string     `db:"email" json:"email"`
}

var txLogUnion = `
	SELECT d.id::text AS id, 'deposit_request' AS kind, 'in' AS direction, d.status,
	       d.status = 'approved' AS done,
	       COALESCE(d.credited_amount, d.amount) AS amount, NULL::numeric AS fee, d.usdt_amount,
	       'exchange' AS bucket, d.tx_hash AS reference, NULL::text AS address,
	       CASE WHEN d.source = 'admin' THEN 'admin' ELSE sv.username END AS via,
	       COALESCE(d.reject_reason, d.user_note) AS note,
	       d.requested_at AS created_at, d.decided_at AS completed_at, d.user_id, d.asset
	FROM deposits d LEFT JOIN users sv ON sv.id = d.supervisor_id
	UNION ALL
	SELECT c.id::text, 'chain_deposit', 'in', c.status, c.status = 'credited',
	       c.amount, NULL, NULL, 'exchange', c.txid, c.address, 'on-chain', NULL,
	       c.first_seen_at, c.credited_at, c.user_id, 'BDX'
	FROM chain_deposits c
	UNION ALL
	SELECT l.id::text, l.kind, CASE WHEN l.amount >= 0 THEN 'in' ELSE 'out' END, 'completed', true,
	       abs(l.amount), NULL, NULL, l.bucket, NULL, NULL, 'admin', l.note,
	       l.created_at, l.created_at, l.user_id, l.asset
	FROM ledger l WHERE l.kind IN ('admin_credit', 'admin_debit')
	UNION ALL
	SELECT w.id::text, 'emergency_withdrawal', 'out', w.status, w.status = 'paid',
	       w.net_amount, w.fee, w.usdt_amount, NULL, w.tx_hash, w.to_address, NULL, w.reject_reason,
	       w.requested_at, CASE WHEN w.status = 'paid' THEN w.decided_at END, w.user_id, w.asset
	FROM stake_withdrawals w
	UNION ALL
	SELECT w.id::text, 'wallet_withdrawal', 'out', w.status, w.status = 'approved',
	       w.net_amount, w.fee, NULL, 'exchange', w.tx_hash, w.to_address, NULL, w.fail_reason,
	       w.requested_at, w.decided_at, w.user_id, w.asset
	FROM wallet_withdrawals w
	UNION ALL
	SELECT ct.id::text, 'member_transfer', 'transfer', 'completed', true,
	       ct.amount, NULL, NULL, ct.bucket, NULL, NULL, rcv.username, 'To ' || ` + memberName("rcv") + `,
	       ct.created_at, ct.created_at, ct.sender_id, ct.asset
	FROM coin_transfers ct JOIN users rcv ON rcv.id = ct.receiver_id`

// txLogFilter is the WHERE clause shared by the list and the totals ($1..$6).
const txLogFilter = `
	WHERE ($1 = 'all' OR t.direction = $1)
	  AND ($2 = '' OR t.kind = $2)
	  AND ($3 = '' OR t.status = $3)
	  AND ($4 = '' OR u.full_name ILIKE $5 OR u.username ILIKE $5 OR u.email ILIKE $5 OR u.crypto_id ILIKE $5
	       OR t.reference ILIKE $5 OR t.address ILIKE $5)
	  AND ($6::date IS NULL OR t.created_at >= $6::date)
	  AND ($7::date IS NULL OR t.created_at < $7::date + 1)`

var txLogKinds = map[string]bool{"": true, "deposit_request": true, "chain_deposit": true,
	"admin_credit": true, "admin_debit": true, "emergency_withdrawal": true, "wallet_withdrawal": true, "member_transfer": true}

// handleAdminTransactions: GET /admin/transactions
// ?direction=all|in|out &kind= &status= &q= &from=YYYY-MM-DD &to=YYYY-MM-DD &limit &offset
func (s *Server) handleAdminTransactions(w http.ResponseWriter, r *http.Request) {
	qs := r.URL.Query()
	limit, offset := pagination(r)
	if r.URL.Query().Get("limit") == "all" { // CSV export
		limit = 100000
	}
	dir := qs.Get("direction")
	if dir == "" {
		dir = "all"
	}
	if dir != "all" && dir != "in" && dir != "out" && dir != "transfer" {
		writeError(w, http.StatusBadRequest, "direction must be all, in, out or transfer")
		return
	}
	kind := qs.Get("kind")
	if !txLogKinds[kind] {
		writeError(w, http.StatusBadRequest, "unknown kind")
		return
	}
	status := strings.TrimSpace(qs.Get("status"))
	if len(status) > 20 {
		writeError(w, http.StatusBadRequest, "unknown status")
		return
	}
	q := strings.TrimSpace(qs.Get("q"))
	if len(q) > 100 {
		q = q[:100]
	}
	var dates [2]*string
	for i, k := range []string{"from", "to"} {
		if v := qs.Get(k); v != "" {
			if _, err := time.Parse("2006-01-02", v); err != nil {
				writeError(w, http.StatusBadRequest, k+" must be a date like 2026-12-31")
				return
			}
			dates[i] = &v
		}
	}
	args := []any{dir, kind, status, q, "%" + escapeLike(q) + "%", dates[0], dates[1]}
	ctx := r.Context()

	list, err := queryList[txLogRow](ctx, s.db, `
		SELECT t.id, t.kind, t.direction, t.status, t.done, t.amount::text AS amount, t.fee::text AS fee,
		       t.usdt_amount::text AS usdt_amount, t.bucket, t.reference, t.address, t.via, t.note,
		       t.created_at, t.completed_at, t.asset,
		       u.id::text AS user_id, u.full_name AS user_name, u.username, u.crypto_id, u.email
		FROM (`+txLogUnion+`) t JOIN users u ON u.id = t.user_id
		`+txLogFilter+`
		ORDER BY t.created_at DESC, t.id LIMIT $8 OFFSET $9`, append(args, limit, offset)...)
	if err != nil {
		serverError(w, err, "transaction log")
		return
	}

	// Totals over every matching row (not just this page); only completed ones move coins.
	var totalIn, totalOut, pendingIn, pendingOut string
	var count int
	if err := s.db.QueryRow(ctx, `
		SELECT count(*),
		       COALESCE(SUM(t.amount) FILTER (WHERE t.direction = 'in' AND t.done AND t.asset = $8), 0)::text,
		       COALESCE(SUM(t.amount) FILTER (WHERE t.direction = 'out' AND t.done AND t.asset = $8), 0)::text,
		       COALESCE(SUM(t.amount) FILTER (WHERE t.direction = 'in' AND t.status = 'pending' AND t.asset = $8), 0)::text,
		       COALESCE(SUM(t.amount) FILTER (WHERE t.direction = 'out' AND NOT t.done AND t.status IN ('pending', 'processing', 'approved') AND t.asset = $8), 0)::text
		FROM (`+txLogUnion+`) t JOIN users u ON u.id = t.user_id
		`+txLogFilter, append(args, coinSymbol)...).Scan(&count, &totalIn, &totalOut, &pendingIn, &pendingOut); err != nil {
		serverError(w, err, "transaction totals")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"transactions": list, "count": count, "coin_symbol": coinSymbol,
		"totals": map[string]string{"in": totalIn, "out": totalOut, "pending_in": pendingIn, "pending_out": pendingOut},
	})
}
