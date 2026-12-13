package api

import (
	"context"
	"encoding/json"
	"errors"
	"math/big"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

const (
	welcomeBonusKey  = "welcome_bonus"
	welcomeBonusKind = "welcome_bonus"
	maxWelcomeBonus  = 1000000 // sanity cap on the admin setting
)

type welcomeBonusSetting struct {
	Enabled bool      `json:"enabled"`
	Amount  string    `json:"amount"`
	Since   time.Time `json:"since"` // accounts created before this do not qualify
}

func loadWelcomeBonus(ctx context.Context, q dbtx) (*welcomeBonusSetting, error) {
	var raw []byte
	err := q.QueryRow(ctx, `SELECT value FROM app_settings WHERE key = $1`, welcomeBonusKey).Scan(&raw)
	if errors.Is(err, pgx.ErrNoRows) {
		return &welcomeBonusSetting{Amount: "0"}, nil
	}
	if err != nil {
		return nil, err
	}
	var st welcomeBonusSetting
	if err := json.Unmarshal(raw, &st); err != nil {
		return nil, err
	}
	return &st, nil
}

// grantWelcomeBonus pays the admin-configured welcome bonus to userID, at most
// once ever (enforced by a unique index on the ledger). It is called when an
// account gets its government ID on file, so each real person qualifies once.
// Returns the amount credited, or "" when nothing was paid.
func grantWelcomeBonus(ctx context.Context, q dbtx, userID string) (string, error) {
	st, err := loadWelcomeBonus(ctx, q)
	if err != nil || !st.Enabled || !positiveAmount(st.Amount) {
		return "", err
	}
	var createdAt time.Time
	if err := q.QueryRow(ctx, `SELECT created_at FROM users WHERE id = $1`, userID).Scan(&createdAt); err != nil {
		return "", err
	}
	if createdAt.Before(st.Since) {
		return "", nil // existing accounts from before the bonus was introduced
	}
	tag, err := q.Exec(ctx, `
		INSERT INTO ledger (user_id, asset, amount, kind, note, bucket)
		VALUES ($1, $2, $3::numeric, $4, 'Welcome bonus', 'earning')
		ON CONFLICT (user_id) WHERE kind = 'welcome_bonus' DO NOTHING`,
		userID, coinSymbol, st.Amount, welcomeBonusKind)
	if err != nil {
		return "", err
	}
	if tag.RowsAffected() == 0 {
		return "", nil // already received it
	}
	if err := creditBucket(ctx, q, userID, coinSymbol, bucketEarning, st.Amount); err != nil {
		return "", err
	}
	return st.Amount, nil
}

func positiveAmount(a string) bool {
	return amountRe.MatchString(a) && strings.Trim(strings.ReplaceAll(a, ".", ""), "0") != ""
}

// ---------- endpoints ----------

func (s *Server) handleAdminGetWelcomeBonus(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	st, err := loadWelcomeBonus(ctx, s.db)
	if err != nil {
		serverError(w, err, "load welcome bonus")
		return
	}
	var paidCount int
	var paidTotal string
	if err := s.db.QueryRow(ctx,
		`SELECT count(*), COALESCE(SUM(amount), 0)::text FROM ledger WHERE kind = $1`, welcomeBonusKind).
		Scan(&paidCount, &paidTotal); err != nil {
		serverError(w, err, "welcome bonus totals")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"enabled": st.Enabled, "amount": st.Amount, "since": st.Since,
		"paid_count": paidCount, "paid_total": paidTotal, "coin_symbol": coinSymbol,
	})
}

type updateWelcomeBonusReq struct {
	Enabled *bool   `json:"enabled"`
	Amount  *string `json:"amount"`
}

// handleAdminUpdateWelcomeBonus lets an admin change the amount or switch the
// bonus on/off. Changes apply to users who qualify from now on.
func (s *Server) handleAdminUpdateWelcomeBonus(w http.ResponseWriter, r *http.Request) {
	var req updateWelcomeBonusReq
	if !decodeJSON(w, r, &req) {
		return
	}
	ctx := r.Context()
	st, err := loadWelcomeBonus(ctx, s.db)
	if err != nil {
		serverError(w, err, "load welcome bonus")
		return
	}
	if st.Since.IsZero() {
		st.Since = time.Now().UTC()
	}
	if req.Enabled != nil {
		st.Enabled = *req.Enabled
	}
	if req.Amount != nil {
		a := strings.TrimSpace(*req.Amount)
		if !amountRe.MatchString(a) {
			writeError(w, http.StatusBadRequest, "amount must be a number with up to 8 decimals")
			return
		}
		if f, ok := new(big.Float).SetString(a); !ok || f.Cmp(big.NewFloat(maxWelcomeBonus)) > 0 {
			writeError(w, http.StatusBadRequest, "amount is too large")
			return
		}
		st.Amount = a
	}
	if st.Enabled && !positiveAmount(st.Amount) {
		writeError(w, http.StatusBadRequest, "set an amount greater than 0, or turn the bonus off")
		return
	}
	raw, _ := json.Marshal(st)
	actor := currentUser(r).ID
	if _, err := s.db.Exec(ctx, `
		INSERT INTO app_settings (key, value, updated_at, updated_by) VALUES ($1, $2::jsonb, now(), $3)
		ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now(), updated_by = EXCLUDED.updated_by`,
		welcomeBonusKey, string(raw), actor); err != nil {
		serverError(w, err, "save welcome bonus")
		return
	}
	s.audit(ctx, actor, "admin.welcome_bonus_update", welcomeBonusKey,
		map[string]any{"enabled": st.Enabled, "amount": st.Amount}, s.clientIP(r))
	s.handleAdminGetWelcomeBonus(w, r)
}
