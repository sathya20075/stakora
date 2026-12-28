package api

import (
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
)

// ---------- Admin operational dashboard: stake requests ----------

// handleAdminOpsSummary returns the headline numbers for the operations dashboard.
func (s *Server) handleAdminOpsSummary(w http.ResponseWriter, r *http.Request) {
	var (
		pendingCount, approvedToday, rejectedToday, activeCount int
		pendingAmount, approvedTodayAmount, activeAmount        string
		oldestPending                                           *time.Time
	)
	err := s.db.QueryRow(r.Context(), `
		SELECT
		  count(*) FILTER (WHERE status = 'pending'),
		  COALESCE(SUM(amount) FILTER (WHERE status = 'pending'), 0)::text,
		  MIN(requested_at) FILTER (WHERE status = 'pending'),
		  count(*) FILTER (WHERE status = 'active' AND decided_at >= date_trunc('day', now())),
		  COALESCE(SUM(amount) FILTER (WHERE status = 'active' AND decided_at >= date_trunc('day', now())), 0)::text,
		  count(*) FILTER (WHERE status = 'rejected' AND decided_at >= date_trunc('day', now())),
		  count(*) FILTER (WHERE status = 'active'),
		  COALESCE(SUM(amount) FILTER (WHERE status = 'active'), 0)::text
		FROM stakes WHERE asset = $1`, coinSymbol).
		Scan(&pendingCount, &pendingAmount, &oldestPending, &approvedToday, &approvedTodayAmount,
			&rejectedToday, &activeCount, &activeAmount)
	if err != nil {
		serverError(w, err, "ops summary")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"coin_symbol":           coinSymbol,
		"pending_count":         pendingCount,
		"pending_amount":        pendingAmount,
		"oldest_pending_at":     oldestPending,
		"approved_today":        approvedToday,
		"approved_today_amount": approvedTodayAmount,
		"rejected_today":        rejectedToday,
		"active_count":          activeCount,
		"active_amount":         activeAmount,
	})
}

// handleAdminApprovals: GET /api/admin/approvals
// How many deposits, stakes, early withdrawals and coin withdrawals wait for an admin's decision,
// for the live badge (polled every few seconds). A queue's key changes whenever
// a request arrives in it or leaves it.
func (s *Server) handleAdminApprovals(w http.ResponseWriter, r *http.Request) {
	var n [4]int
	var keys [4]string
	err := s.db.QueryRow(r.Context(), `
		SELECT d.n, d.k, s.n, s.k, w.n, w.k, c.n, c.k
		FROM (SELECT count(*)::int AS n, md5(COALESCE(string_agg(id::text, ',' ORDER BY id), '')) AS k FROM deposits WHERE status = 'pending' AND asset = $1) d,
		     (SELECT count(*)::int AS n, md5(COALESCE(string_agg(id::text, ',' ORDER BY id), '')) AS k FROM stakes WHERE status = 'pending' AND asset = $1) s,
		     (SELECT count(*)::int AS n, md5(COALESCE(string_agg(id::text, ',' ORDER BY id), '')) AS k FROM stake_withdrawals WHERE status = 'pending') w,
		     (SELECT count(*)::int AS n, md5(COALESCE(string_agg(id::text || status, ',' ORDER BY id), '')) AS k FROM wallet_withdrawals WHERE status IN ('pending', 'processing')) c`, coinSymbol).
		Scan(&n[0], &keys[0], &n[1], &keys[1], &n[2], &keys[2], &n[3], &keys[3])
	if err != nil {
		serverError(w, err, "pending approvals")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"deposits": n[0], "stakes": n[1], "withdrawals": n[2], "wallet_withdrawals": n[3], "total": n[0] + n[1] + n[2] + n[3],
		"keys": map[string]string{"deposits": keys[0], "stakes": keys[1], "withdrawals": keys[2], "wallet_withdrawals": keys[3]},
	})
}

type stakeRequestRow struct {
	ID              string     `db:"id" json:"id"`
	Status          string     `db:"status" json:"status"`
	Amount          string     `db:"amount" json:"amount"`
	PlanName        string     `db:"plan_name" json:"plan_name"`
	RatePercent     string     `db:"rate_percent" json:"rate_percent"`
	RatePeriod      string     `db:"rate_period" json:"rate_period"`
	TenureMonths    int        `db:"tenure_months" json:"tenure_months"`
	MonthlyReward   string     `db:"monthly_reward" json:"monthly_reward"`
	MaturityValue   string     `db:"maturity_value" json:"maturity_value"`
	RequestedAt     time.Time  `db:"requested_at" json:"requested_at"`
	DecidedAt       *time.Time `db:"decided_at" json:"decided_at"`
	DecidedBy       *string    `db:"decided_by" json:"decided_by"`
	RejectReason    *string    `db:"reject_reason" json:"reject_reason"`
	StartedAt       time.Time  `db:"started_at" json:"started_at"`
	EndsAt          time.Time  `db:"ends_at" json:"ends_at"`
	UserID          string     `db:"user_id" json:"user_id"`
	UserName        string     `db:"user_name" json:"user_name"`
	Username        *string    `db:"username" json:"username"`
	CryptoID        string     `db:"crypto_id" json:"crypto_id"`
	Email           string     `db:"email" json:"email"`
	UserStatus      string     `db:"user_status" json:"user_status"`
	WalletBalance   string     `db:"wallet_balance" json:"wallet_balance"`
	UserActiveStake string     `db:"user_active_stake" json:"user_active_stake"`
}

// handleAdminListStakeRequests lists stake requests for the operations queue.
// ?status=pending (default) | active (approved) | rejected | all, ?q= searches
// name, username, email or crypto ID.
func (s *Server) handleAdminListStakeRequests(w http.ResponseWriter, r *http.Request) {
	limit, offset := pagination(r)
	status := r.URL.Query().Get("status")
	switch status {
	case "", "pending":
		status = "pending"
	case "active", "rejected", "all":
	default:
		writeError(w, http.StatusBadRequest, "status must be pending, active, rejected or all")
		return
	}
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	if len(q) > 100 {
		q = q[:100]
	}
	pattern := "%" + escapeLike(q) + "%"
	// Pending: oldest first (work the queue in order). Decided: most recent first.
	order := "s.requested_at ASC"
	if status != "pending" {
		order = "COALESCE(s.decided_at, s.requested_at) DESC"
	}
	where := `s.asset = $1 AND ($2 = 'all' OR s.status = $2)
		AND ($3 = '' OR u.full_name ILIKE $4 OR u.username ILIKE $4 OR u.email ILIKE $4 OR u.crypto_id ILIKE $4)`
	if status == "all" {
		where = `s.asset = $1 AND s.status IN ('pending', 'active', 'rejected') AND ($2 = 'all')
		AND ($3 = '' OR u.full_name ILIKE $4 OR u.username ILIKE $4 OR u.email ILIKE $4 OR u.crypto_id ILIKE $4)`
	}
	list, err := queryList[stakeRequestRow](r.Context(), s.db, `
		SELECT s.id::text AS id, s.status, s.amount::text AS amount, p.name AS plan_name,
		       s.rate_percent::text AS rate_percent, s.rate_period, s.tenure_months,
		       s.monthly_reward::text AS monthly_reward,
		       (s.amount + s.monthly_reward * s.tenure_months)::text AS maturity_value,
		       s.requested_at, s.decided_at, d.username AS decided_by, s.reject_reason,
		       s.started_at, s.ends_at,
		       u.id::text AS user_id, u.full_name AS user_name, u.username, u.crypto_id, u.email,
		       u.status AS user_status,
		       COALESCE((SELECT balance FROM wallets wl WHERE wl.user_id = u.id AND wl.asset = s.asset), 0)::text AS wallet_balance,
		       COALESCE((SELECT SUM(amount) FROM stakes a WHERE a.user_id = u.id AND a.status = 'active'), 0)::text AS user_active_stake
		FROM stakes s
		JOIN staking_plans p ON p.id = s.plan_id
		JOIN users u ON u.id = s.user_id
		LEFT JOIN users d ON d.id = s.decided_by
		WHERE `+where+`
		ORDER BY `+order+`
		LIMIT $5 OFFSET $6`, coinSymbol, status, q, pattern, limit, offset)
	if err != nil {
		serverError(w, err, "list stake requests")
		return
	}
	writeJSON(w, http.StatusOK, list)
}

// loadPendingForUpdate locks a stake request. If it is no longer pending it
// writes a 409 describing who already decided it and returns ok=false.
func (s *Server) loadPendingForUpdate(w http.ResponseWriter, r *http.Request, tx pgx.Tx, id string) (userID, amount string, ok bool) {
	ctx := r.Context()
	var status string
	var decidedBy *string
	err := tx.QueryRow(ctx, `
		SELECT s.user_id::text, s.amount::text, s.status, d.username
		FROM stakes s LEFT JOIN users d ON d.id = s.decided_by
		WHERE s.id = $1 FOR UPDATE OF s`, id).Scan(&userID, &amount, &status, &decidedBy)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusNotFound, "stake request not found")
		return "", "", false
	}
	if err != nil {
		serverError(w, err, "load stake request")
		return "", "", false
	}
	if status != "pending" {
		verb := map[string]string{"active": "approved", "rejected": "rejected", "redeemed": "approved"}[status]
		by := ""
		if decidedBy != nil {
			by = " by @" + *decidedBy
		}
		writeError(w, http.StatusConflict, "this request was already "+verb+by)
		return "", "", false
	}
	return userID, amount, true
}

// handleAdminApproveStake approves a pending request: the stake becomes active
// and its fixed tenure starts now (the held amount is already locked).
func (s *Server) handleAdminApproveStake(w http.ResponseWriter, r *http.Request) {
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
	userID, amount, ok := s.loadPendingForUpdate(w, r, tx, id)
	if !ok {
		return
	}
	if _, err := tx.Exec(ctx, `
		UPDATE stakes SET status = 'active', started_at = now(),
		       ends_at = now() + make_interval(months => tenure_months),
		       decided_at = now(), decided_by = $2
		WHERE id = $1`, id, actor); err != nil {
		serverError(w, err, "approve stake")
		return
	}
	// The staker's sponsor earns the 2 % referral bonus on this stake.
	if err := grantReferralBonus(ctx, tx, id); err != nil {
		serverError(w, err, "referral bonus")
		return
	}
	if err := tx.Commit(ctx); err != nil {
		serverError(w, err, "commit")
		return
	}
	s.audit(ctx, actor, "admin.stake_approve", id, map[string]string{"user_id": userID, "amount": amount}, s.clientIP(r))
	s.writeStakeRequest(w, r, id)
}

type rejectStakeReq struct {
	Reason string `json:"reason"`
}

// handleAdminRejectStake rejects a pending request and returns the held amount
// to the user's available balance.
func (s *Server) handleAdminRejectStake(w http.ResponseWriter, r *http.Request) {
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
	actor := currentUser(r).ID
	tx, err := s.db.Begin(ctx)
	if err != nil {
		serverError(w, err, "begin tx")
		return
	}
	defer tx.Rollback(ctx)
	userID, amount, ok := s.loadPendingForUpdate(w, r, tx, id)
	if !ok {
		return
	}
	if _, err := tx.Exec(ctx, `
		UPDATE stakes SET status = 'rejected', reject_reason = $3, decided_at = now(), decided_by = $2
		WHERE id = $1`, id, actor, reason); err != nil {
		serverError(w, err, "reject stake")
		return
	}
	// Refund each part to the balance it was paid from.
	var fromEarning, fromExchange string
	if err := tx.QueryRow(ctx, `SELECT from_earning::text, (amount - from_earning)::text FROM stakes WHERE id = $1`, id).
		Scan(&fromEarning, &fromExchange); err != nil {
		serverError(w, err, "load stake split")
		return
	}
	for _, part := range []struct{ bucket, amount string }{{bucketExchange, fromExchange}, {bucketEarning, fromEarning}} {
		if !positiveAmount(trimZeros(part.amount)) {
			continue
		}
		if err := creditBucket(ctx, tx, userID, coinSymbol, part.bucket, part.amount); err != nil {
			serverError(w, err, "refund")
			return
		}
		if err := addLedgerBucket(ctx, tx, userID, coinSymbol, part.bucket, part.amount, false, "stake_refund", &id, "Stake request rejected: "+reason); err != nil {
			serverError(w, err, "ledger")
			return
		}
	}
	if err := tx.Commit(ctx); err != nil {
		serverError(w, err, "commit")
		return
	}
	s.audit(ctx, actor, "admin.stake_reject", id, map[string]string{"user_id": userID, "amount": amount, "reason": reason}, s.clientIP(r))
	s.writeStakeRequest(w, r, id)
}

func (s *Server) writeStakeRequest(w http.ResponseWriter, r *http.Request, id string) {
	list, err := queryList[stakeRow](r.Context(), s.db, `SELECT `+stakeCols+` `+stakeFrom+` WHERE s.id = $1`, id)
	if err != nil || len(list) == 0 {
		serverError(w, err, "reload stake")
		return
	}
	writeJSON(w, http.StatusOK, list[0])
}
