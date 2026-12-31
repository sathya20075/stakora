package api

import (
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
)

// ---------- Stats ----------

func (s *Server) handleAdminStats(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	var users, blocked, activeStakes int
	var walletTotal, exchangeTotal, earningTotal, returnsTotal, staked, accrued, committed, remainingUSD string
	err := s.db.QueryRow(ctx, `
		SELECT (SELECT count(*) FROM users),
		       (SELECT count(*) FROM users WHERE status = 'blocked'),
		       (SELECT count(*) FROM stakes WHERE status = 'active'),
		       w.total, w.exchange, w.earning, w.returns,
		       st.staked, st.accrued, st.committed, st.remaining_usd
		FROM (SELECT COALESCE(SUM(s.amount), 0)::text AS staked,
		             COALESCE(SUM((SELECT SUM(r.bdx_amount) FROM stake_rewards r WHERE r.stake_id = s.id)), 0)::text AS accrued,
		             COALESCE(SUM(s.monthly_usd * (s.tenure_months -
		                 (SELECT count(*) FROM stake_rewards r WHERE r.stake_id = s.id))), 0)::text AS remaining_usd,
		             COALESCE(SUM(s.monthly_reward * s.tenure_months), 0)::text AS committed
		      FROM stakes s WHERE s.status = 'active' AND s.asset = $1) st,
		     (SELECT COALESCE(SUM(balance + earning_balance + returns_balance), 0)::text AS total,
		             COALESCE(SUM(balance), 0)::text AS exchange,
		             COALESCE(SUM(earning_balance), 0)::text AS earning,
		             COALESCE(SUM(returns_balance), 0)::text AS returns
		      FROM wallets WHERE asset = $1) w`, coinSymbol).
		Scan(&users, &blocked, &activeStakes, &walletTotal, &exchangeTotal, &earningTotal, &returnsTotal, &staked, &accrued, &committed, &remainingUSD)
	if err != nil {
		serverError(w, err, "stats")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"coin": coinSymbol, "users": users, "blocked_users": blocked, "active_stakes": activeStakes,
		"wallet_total": walletTotal, "exchange_total": exchangeTotal, "earning_total": earningTotal, "returns_total": returnsTotal,
		"staked_total":    staked,
		"rewards_accrued": accrued, "rewards_committed": committed,
		"rewards_remaining_usd": remainingUSD, // USD rewards still to pay on active USD-priced stakes
	})
}

// ---------- Users ----------

type adminUserRow struct {
	ID           string    `db:"id" json:"id"`
	CryptoID     string    `db:"crypto_id" json:"crypto_id"`
	Username     *string   `db:"username" json:"username"`
	Email        string    `db:"email" json:"email"`
	FullName     string    `db:"full_name" json:"full_name"`
	Role         string    `db:"role" json:"role"`
	Status       string    `db:"status" json:"status"`
	GoogleLinked bool      `db:"google_linked" json:"google_linked"`
	Activated    bool      `db:"email_verified" json:"email_verified"`
	CreatedAt    time.Time `db:"created_at" json:"created_at"`
}

func escapeLike(s string) string {
	return strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(s)
}

func (s *Server) handleAdminListUsers(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	limit, offset := pagination(r)
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	if len(q) > 100 {
		q = q[:100]
	}
	pattern := "%" + escapeLike(q) + "%"

	list, err := queryList[adminUserRow](ctx, s.db, `
		SELECT id::text AS id, crypto_id, username, email, full_name, role, status, google_sub IS NOT NULL AS google_linked, email_verified, created_at
		FROM users WHERE ($1 = '' OR email ILIKE $2 OR full_name ILIKE $2 OR username ILIKE $2 OR crypto_id ILIKE $2)
		ORDER BY created_at DESC LIMIT $3 OFFSET $4`, q, pattern, limit, offset)
	if err != nil {
		serverError(w, err, "list users")
		return
	}
	var total int
	if err := s.db.QueryRow(ctx,
		`SELECT count(*) FROM users WHERE ($1 = '' OR email ILIKE $2 OR full_name ILIKE $2 OR username ILIKE $2 OR crypto_id ILIKE $2)`, q, pattern).Scan(&total); err != nil {
		serverError(w, err, "count users")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"users": list, "total": total})
}

func (s *Server) handleAdminGetUser(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	user, err := s.loadUser(ctx, s.db, id)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusNotFound, "user not found")
		return
	}
	if err != nil {
		serverError(w, err, "load user")
		return
	}
	wallets, err := s.userWallets(ctx, id)
	if err != nil {
		serverError(w, err, "wallets")
		return
	}
	stakes, err := s.userStakes(ctx, id)
	if err != nil {
		serverError(w, err, "stakes")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"user": user, "wallets": wallets, "stakes": stakes})
}

type adminUpdateUserReq struct {
	Status *string `json:"status"`
	Role   *string `json:"role"`
}

func (s *Server) handleAdminUpdateUser(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	actor := currentUser(r)
	if id == actor.ID {
		writeError(w, http.StatusBadRequest, "you cannot change your own role or status")
		return
	}
	var req adminUpdateUserReq
	if !decodeJSON(w, r, &req) {
		return
	}
	if req.Status != nil && *req.Status != "active" && *req.Status != "blocked" {
		writeError(w, http.StatusBadRequest, "status must be active or blocked")
		return
	}
	if req.Role != nil && *req.Role != roleUser && *req.Role != roleAdmin {
		writeError(w, http.StatusBadRequest, "role must be user or admin")
		return
	}
	if req.Role != nil && actor.Role != roleSuperAdmin {
		writeError(w, http.StatusForbidden, "only the Super Admin can grant or revoke admin access")
		return
	}
	if req.Status != nil && actor.Role != roleSuperAdmin {
		writeError(w, http.StatusForbidden, "only the Super Admin can block or unblock users")
		return
	}
	ctx := r.Context()
	tx, err := s.db.Begin(ctx)
	if err != nil {
		serverError(w, err, "begin tx")
		return
	}
	defer tx.Rollback(ctx)
	// Admin accounts are managed by the Super Admin only; the Super Admin
	// itself is set with SUPER_ADMIN_EMAIL and cannot be changed here.
	var targetRole string
	err = tx.QueryRow(ctx, `SELECT role FROM users WHERE id = $1 FOR UPDATE`, id).Scan(&targetRole)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusNotFound, "user not found")
		return
	}
	if err != nil {
		serverError(w, err, "load user")
		return
	}
	switch {
	case targetRole == roleSuperAdmin:
		writeError(w, http.StatusForbidden, "the Super Admin account cannot be changed in the app")
		return
	case targetRole == roleAdmin && actor.Role != roleSuperAdmin:
		writeError(w, http.StatusForbidden, "only the Super Admin can manage admin accounts")
		return
	}
	tag, err := tx.Exec(ctx, `
		UPDATE users SET status = COALESCE($2::text, status), role = COALESCE($3::text, role),
		       updated_at = now()
		WHERE id = $1`, id, req.Status, req.Role)
	if isMaxAdminsError(err) {
		writeError(w, http.StatusConflict, maxAdminsMsg)
		return
	}
	if err != nil {
		serverError(w, err, "update user")
		return
	}
	if tag.RowsAffected() == 0 {
		writeError(w, http.StatusNotFound, "user not found")
		return
	}
	// Blocked: sign out. New admin: sign out too, so they sign in again with the emailed code.
	newAdmin := req.Role != nil && *req.Role == roleAdmin && targetRole != roleAdmin
	if (req.Status != nil && *req.Status == "blocked") || newAdmin {
		if _, err := tx.Exec(ctx, `UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`, id); err != nil {
			serverError(w, err, "revoke sessions")
			return
		}
	}
	if err := tx.Commit(ctx); err != nil {
		serverError(w, err, "commit")
		return
	}
	s.audit(ctx, actor.ID, "admin.user_update", id, req, s.clientIP(r))
	user, err := s.loadUser(ctx, s.db, id)
	if err != nil {
		serverError(w, err, "reload user")
		return
	}
	writeJSON(w, http.StatusOK, user)
}

type adjustBalanceReq struct {
	Amount    string `json:"amount"`
	Direction string `json:"direction"` // credit | debit
	Bucket    string `json:"bucket"`    // exchange (default) | earning | returns
	Note      string `json:"note"`
}

// handleAdminAdjustBalance credits/debits a user's BELDEX (BDX) wallet.
func (s *Server) handleAdminAdjustBalance(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	var req adjustBalanceReq
	if !decodeJSON(w, r, &req) {
		return
	}
	req.Amount = strings.TrimSpace(req.Amount)
	req.Note = strings.TrimSpace(req.Note)
	switch {
	case !amountRe.MatchString(req.Amount) || strings.Trim(strings.ReplaceAll(req.Amount, ".", ""), "0") == "":
		writeError(w, http.StatusBadRequest, "amount must be a positive number with up to 8 decimals")
		return
	case req.Direction != "credit" && req.Direction != "debit":
		writeError(w, http.StatusBadRequest, "direction must be credit or debit")
		return
	case req.Bucket != "" && bucketColumn(req.Bucket) == "":
		writeError(w, http.StatusBadRequest, "bucket must be exchange, earning or returns")
		return
	case utf8.RuneCountInString(req.Note) < 3 || utf8.RuneCountInString(req.Note) > 200:
		writeError(w, http.StatusBadRequest, "a note of 3-200 characters is required")
		return
	}

	ctx := r.Context()
	actor := currentUser(r)
	tx, err := s.db.Begin(ctx)
	if err != nil {
		serverError(w, err, "begin tx")
		return
	}
	defer tx.Rollback(ctx)

	var exists bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM users WHERE id = $1)`, id).Scan(&exists); err != nil || !exists {
		writeError(w, http.StatusNotFound, "user not found")
		return
	}
	if req.Bucket == "" {
		req.Bucket = bucketExchange
	}
	if req.Direction == "credit" {
		err = creditBucket(ctx, tx, id, coinSymbol, req.Bucket, req.Amount)
	} else {
		var ok bool
		ok, err = debitBucket(ctx, tx, id, coinSymbol, req.Bucket, req.Amount)
		if err == nil && !ok {
			writeError(w, http.StatusBadRequest, "insufficient balance for debit")
			return
		}
	}
	if err != nil {
		serverError(w, err, "adjust balance")
		return
	}
	if err := addLedgerBucket(ctx, tx, id, coinSymbol, req.Bucket, req.Amount, req.Direction == "debit", "admin_"+req.Direction, nil, req.Note); err != nil {
		serverError(w, err, "ledger")
		return
	}
	if err := tx.Commit(ctx); err != nil {
		serverError(w, err, "commit")
		return
	}
	s.audit(ctx, actor.ID, "admin.balance_"+req.Direction, id, req, s.clientIP(r))
	wallets, err := s.userWallets(ctx, id)
	if err != nil {
		serverError(w, err, "wallets")
		return
	}
	writeJSON(w, http.StatusOK, wallets)
}

// ---------- Plans ----------

func (s *Server) handleAdminListPlans(w http.ResponseWriter, r *http.Request) {
	list, err := queryList[planRow](r.Context(), s.db,
		`SELECT `+planCols+` FROM staking_plans ORDER BY staking_plans.is_active DESC, staking_plans.min_amount, staking_plans.tenure_months`)
	if err != nil {
		serverError(w, err, "list plans")
		return
	}
	writeJSON(w, http.StatusOK, list)
}

// planReq defines a BELDEX plan. Set min_amount == max_amount for a
// fixed-amount plan (e.g. "stake exactly 1000 BDX").
type planReq struct {
	Name         string `json:"name"`
	RatePercent  string `json:"rate_percent"`
	RatePeriod   string `json:"rate_period"` // month | year
	TenureMonths int    `json:"tenure_months"`
	MinAmount    string `json:"min_amount"`
	MaxAmount    string `json:"max_amount"`
	Description  string `json:"description"`
	IsActive     *bool  `json:"is_active"`
}

func (p *planReq) normalizeAndValidate() string {
	p.Name = strings.TrimSpace(p.Name)
	p.RatePercent = strings.TrimSpace(p.RatePercent)
	p.RatePeriod = strings.ToLower(strings.TrimSpace(p.RatePeriod))
	p.MinAmount = strings.TrimSpace(p.MinAmount)
	p.MaxAmount = strings.TrimSpace(p.MaxAmount)
	p.Description = strings.TrimSpace(p.Description)
	switch {
	case utf8.RuneCountInString(p.Name) < 2 || utf8.RuneCountInString(p.Name) > 60:
		return "name must be 2-60 characters"
	case !rateRe.MatchString(p.RatePercent):
		return "interest rate must be a number with up to 4 decimals"
	case p.RatePeriod != "month" && p.RatePeriod != "year":
		return "rate period must be month or year"
	case p.TenureMonths < 1 || p.TenureMonths > 120:
		return "tenure must be between 1 and 120 months"
	case !amountRe.MatchString(p.MinAmount) || !amountRe.MatchString(p.MaxAmount):
		return "min/max amounts must be positive numbers with up to 8 decimals"
	case utf8.RuneCountInString(p.Description) > 500:
		return "description must be at most 500 characters"
	}
	return ""
}

const planCheckMsg = "invalid plan values (rate must be > 0 and <= 100, min > 0, max >= min)"

func (s *Server) handleAdminCreatePlan(w http.ResponseWriter, r *http.Request) {
	var req planReq
	if !decodeJSON(w, r, &req) {
		return
	}
	if msg := req.normalizeAndValidate(); msg != "" {
		writeError(w, http.StatusBadRequest, msg)
		return
	}
	active := req.IsActive == nil || *req.IsActive
	ctx := r.Context()
	list, err := queryList[planRow](ctx, s.db, `
		INSERT INTO staking_plans (name, asset, rate_percent, rate_period, tenure_months, min_amount, max_amount, description, is_active)
		VALUES ($1, $2, $3::numeric, $4, $5, $6::numeric, $7::numeric, $8, $9)
		RETURNING `+planCols,
		req.Name, coinSymbol, req.RatePercent, req.RatePeriod, req.TenureMonths, req.MinAmount, req.MaxAmount, req.Description, active)
	if isCheckViolation(err) {
		writeError(w, http.StatusBadRequest, planCheckMsg)
		return
	}
	if err != nil || len(list) == 0 {
		serverError(w, err, "create plan")
		return
	}
	s.audit(ctx, currentUser(r).ID, "admin.plan_create", list[0].ID, req, s.clientIP(r))
	writeJSON(w, http.StatusCreated, list[0])
}

// Updating a plan never changes existing stakes: each one keeps the plan name,
// rate, tenure, monthly reward and dates it was made with (migration 044).
func (s *Server) handleAdminUpdatePlan(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	var req planReq
	if !decodeJSON(w, r, &req) {
		return
	}
	if msg := req.normalizeAndValidate(); msg != "" {
		writeError(w, http.StatusBadRequest, msg)
		return
	}
	ctx := r.Context()
	list, err := queryList[planRow](ctx, s.db, `
		UPDATE staking_plans SET name = $2, asset = $3, rate_percent = $4::numeric, rate_period = $5,
		  tenure_months = $6, min_amount = $7::numeric, max_amount = $8::numeric, description = $9,
		  is_active = COALESCE($10::boolean, is_active)
		WHERE id = $1
		RETURNING `+planCols,
		id, req.Name, coinSymbol, req.RatePercent, req.RatePeriod, req.TenureMonths, req.MinAmount, req.MaxAmount, req.Description, req.IsActive)
	if isCheckViolation(err) {
		writeError(w, http.StatusBadRequest, planCheckMsg)
		return
	}
	if err != nil {
		serverError(w, err, "update plan")
		return
	}
	if len(list) == 0 {
		writeError(w, http.StatusNotFound, "plan not found")
		return
	}
	s.audit(ctx, currentUser(r).ID, "admin.plan_update", id, req, s.clientIP(r))
	writeJSON(w, http.StatusOK, list[0])
}

// ---------- Stakes / audit ----------

type adminStakeRow struct {
	UserEmail string `db:"user_email" json:"user_email"`
	stakeRow
}

func (s *Server) handleAdminListStakes(w http.ResponseWriter, r *http.Request) {
	limit, offset := pagination(r)
	status := r.URL.Query().Get("status")
	switch status {
	case "pending", "active", "rejected", "redeemed", "withdrawn":
	default:
		status = ""
	}
	list, err := queryList[adminStakeRow](r.Context(), s.db, `
		SELECT u.email AS user_email, `+stakeCols+` `+stakeFrom+`
		JOIN users u ON u.id = s.user_id
		WHERE ($1 = '' OR s.status = $1)
		ORDER BY s.requested_at DESC LIMIT $2 OFFSET $3`, status, limit, offset)
	if err != nil {
		serverError(w, err, "list stakes")
		return
	}
	writeJSON(w, http.StatusOK, list)
}

type auditRow struct {
	ID         int64     `db:"id" json:"id"`
	ActorEmail *string   `db:"actor_email" json:"actor_email"`
	Action     string    `db:"action" json:"action"`
	Target     *string   `db:"target" json:"target"`
	Details    *string   `db:"details" json:"details"`
	IP         *string   `db:"ip" json:"ip"`
	CreatedAt  time.Time `db:"created_at" json:"created_at"`
}

func (s *Server) handleAdminAuditLogs(w http.ResponseWriter, r *http.Request) {
	limit, offset := pagination(r)
	list, err := queryList[auditRow](r.Context(), s.db, `
		SELECT a.id, u.email AS actor_email, a.action, a.target, a.details::text AS details, a.ip, a.created_at
		FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_id
		ORDER BY a.id DESC LIMIT $1 OFFSET $2`, limit, offset)
	if err != nil {
		serverError(w, err, "audit logs")
		return
	}
	writeJSON(w, http.StatusOK, list)
}
