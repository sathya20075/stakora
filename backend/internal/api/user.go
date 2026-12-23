package api

import (
	"context"
	"net/http"
	"time"

	"makeadeal/internal/security"
)

func (s *Server) handleGetMe(w http.ResponseWriter, r *http.Request) {
	u, err := s.loadUser(r.Context(), s.db, currentUser(r).ID)
	if err != nil {
		serverError(w, err, "load user")
		return
	}
	writeJSON(w, http.StatusOK, u)
}

type updateMeReq struct {
	FirstName *string `json:"first_name"`
	LastName  *string `json:"last_name"`
	FullName  *string `json:"full_name"` // older app versions: split into first + last
	Phone     *string `json:"phone"`
}

func (s *Server) handleUpdateMe(w http.ResponseWriter, r *http.Request) {
	var req updateMeReq
	if !decodeJSON(w, r, &req) {
		return
	}
	// nil = leave unchanged. clearLast: an old-style one-word full name removes the last name.
	var first, last *string
	clearLast := false
	switch {
	case req.FirstName != nil || req.LastName != nil:
		f, l := cleanPersonName(deref(req.FirstName)), cleanPersonName(deref(req.LastName))
		if msg := personNameProblem("first name", f); msg != "" {
			writeError(w, http.StatusBadRequest, msg)
			return
		}
		if msg := personNameProblem("last name", l); msg != "" {
			writeError(w, http.StatusBadRequest, msg)
			return
		}
		first, last = &f, &l
	case req.FullName != nil:
		n := cleanPersonName(*req.FullName)
		if !validName(n) {
			writeError(w, http.StatusBadRequest, "full name must be 2-100 characters")
			return
		}
		f, l := splitFullName(n)
		first, last, clearLast = &f, l, l == nil
	}
	var full *string
	if first != nil {
		n := *first
		if last != nil {
			n += " " + *last
		}
		full = &n
	}
	if req.Phone != nil {
		p := normalizePhone(*req.Phone)
		if p != "" && !phoneRe.MatchString(p) {
			writeError(w, http.StatusBadRequest, phoneFormatMsg)
			return
		}
		req.Phone = &p
	}
	ctx := r.Context()
	id := currentUser(r).ID
	_, err := s.db.Exec(ctx, `
		UPDATE users SET
		  full_name  = COALESCE($2::text, full_name),
		  first_name = COALESCE($4::text, first_name),
		  last_name  = CASE WHEN $6::boolean THEN NULL ELSE COALESCE($5::text, last_name) END,
		  phone      = CASE WHEN $3::text IS NULL THEN phone ELSE NULLIF($3::text, '') END,
		  updated_at = now()
		WHERE id = $1`, id, full, req.Phone, first, last, clearLast)
	if isUniqueViolationOn(err, "users_phone_key") {
		writeError(w, http.StatusConflict, "this phone number is already registered to another account")
		return
	}
	if err != nil {
		serverError(w, err, "update user")
		return
	}
	s.handleGetMe(w, r)
}

type changePasswordReq struct {
	CurrentPassword string `json:"current_password"`
	NewPassword     string `json:"new_password"`
}

func (s *Server) handleChangePassword(w http.ResponseWriter, r *http.Request) {
	var req changePasswordReq
	if !decodeJSON(w, r, &req) {
		return
	}
	ctx := r.Context()
	id := currentUser(r).ID

	var hash *string
	if err := s.db.QueryRow(ctx, `SELECT password_hash FROM users WHERE id = $1`, id).Scan(&hash); err != nil {
		serverError(w, err, "load hash")
		return
	}
	// OAuth-only accounts (no password yet) may set one without a current password.
	if hash != nil && !security.VerifyPassword(req.CurrentPassword, *hash) {
		writeError(w, http.StatusBadRequest, "current password is incorrect")
		return
	}
	if msg := validatePassword(req.NewPassword); msg != "" {
		writeError(w, http.StatusBadRequest, msg)
		return
	}
	newHash, err := security.HashPassword(req.NewPassword)
	if err != nil {
		serverError(w, err, "hash password")
		return
	}

	tx, err := s.db.Begin(ctx)
	if err != nil {
		serverError(w, err, "begin tx")
		return
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `UPDATE users SET password_hash = $2, updated_at = now() WHERE id = $1`, id, newHash); err != nil {
		serverError(w, err, "update password")
		return
	}
	// Sign out every other device.
	if _, err := tx.Exec(ctx, `UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`, id); err != nil {
		serverError(w, err, "revoke sessions")
		return
	}
	resp, err := s.issueSession(ctx, tx, w, r, id, nil)
	if err != nil {
		serverError(w, err, "issue session")
		return
	}
	if err := tx.Commit(ctx); err != nil {
		serverError(w, err, "commit")
		return
	}
	s.audit(ctx, id, "user.password_changed", id, nil, s.clientIP(r))
	writeJSON(w, http.StatusOK, resp)
}

// ---------- Wallets & ledger ----------

type walletRow struct {
	Asset   string `db:"asset" json:"asset"`
	Balance string `db:"balance" json:"balance"` // = exchange_balance, kept for older clients
	// The three balances (migration 020).
	ExchangeBalance string `db:"exchange_balance" json:"exchange_balance"` // purchased coins, used for staking
	EarningBalance  string `db:"earning_balance" json:"earning_balance"`   // bonuses; up to 40 % of a stake
	ReturnsBalance  string `db:"returns_balance" json:"returns_balance"`   // staking rewards
	Staked          string `db:"staked" json:"staked"`
	Accrued         string `db:"accrued" json:"accrued"` // rewards credited so far on active stakes (now in Monthly Returns)
	Pending         string `db:"pending" json:"pending"` // held in stake requests awaiting admin approval
}

// userWallets returns the user's BELDEX position: available balance, amount
// locked in active stakes, and monthly rewards accumulated on those stakes.
func (s *Server) userWallets(ctx context.Context, userID string) ([]walletRow, error) {
	return queryList[walletRow](ctx, s.db, `
		SELECT $2::text AS asset,
		       COALESCE(wl.balance, 0)::text AS balance,
		       COALESCE(wl.balance, 0)::text AS exchange_balance,
		       COALESCE(wl.earning_balance, 0)::text AS earning_balance,
		       COALESCE(wl.returns_balance, 0)::text AS returns_balance,
		       COALESCE(st.staked, 0)::text AS staked,
		       COALESCE(st.accrued, 0)::text AS accrued,
		       COALESCE((SELECT SUM(amount) FROM stakes WHERE user_id = $1 AND status = 'pending' AND asset = $2), 0)::text AS pending
		FROM (SELECT SUM(s.amount) AS staked,
		             SUM((SELECT COALESCE(SUM(r.bdx_amount), 0) FROM stake_rewards r WHERE r.stake_id = s.id)) AS accrued
		      FROM stakes s WHERE s.user_id = $1 AND s.status = 'active' AND s.asset = $2) st
		LEFT JOIN wallets wl ON wl.user_id = $1 AND wl.asset = $2`, userID, coinSymbol)
}

func (s *Server) handleMyWallets(w http.ResponseWriter, r *http.Request) {
	list, err := s.userWallets(r.Context(), currentUser(r).ID)
	if err != nil {
		serverError(w, err, "wallets")
		return
	}
	writeJSON(w, http.StatusOK, list)
}

type ledgerRow struct {
	ID        int64     `db:"id" json:"id"`
	Asset     string    `db:"asset" json:"asset"`
	Amount    string    `db:"amount" json:"amount"`
	Kind      string    `db:"kind" json:"kind"`
	Bucket    string    `db:"bucket" json:"bucket"` // exchange | earning | returns
	Note      *string   `db:"note" json:"note"`
	CreatedAt time.Time `db:"created_at" json:"created_at"`
}

func (s *Server) handleMyLedger(w http.ResponseWriter, r *http.Request) {
	list, err := queryList[ledgerRow](r.Context(), s.db, `
		SELECT id, asset, amount::text AS amount, kind, bucket, note, created_at
		FROM ledger WHERE user_id = $1 ORDER BY id DESC LIMIT 100`, currentUser(r).ID)
	if err != nil {
		serverError(w, err, "ledger")
		return
	}
	writeJSON(w, http.StatusOK, list)
}
