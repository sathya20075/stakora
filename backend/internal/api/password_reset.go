package api

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"errors"
	"fmt"
	"log"
	"math/big"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"makeadeal/internal/mail"
	"makeadeal/internal/security"
)

// Forgot password: the member asks for a 6-digit code by email, then sends it
// back with a new password.
//
// - The answer to "send me a code" is the same whether or not the email is
//   registered, and the email goes out in the background, so the endpoint
//   cannot be used to find out who has an account.
// - Only an HMAC of the code is stored. A code lasts 10 minutes, allows 5
//   wrong tries, and works once; a new code retires the older ones.
// - At most one code a minute and 5 an hour per account.
// - A successful reset signs the account out everywhere and clears any
//   sign-in lock; the member then signs in with the new password.

const (
	resetCodeTTL       = 10 * time.Minute
	resetMaxAttempts   = 5
	resetMinGap        = time.Minute
	resetMaxPerHour    = 5
	resetBadCodeMsg    = "that code is wrong or has expired; request a new one if needed"
	resetEmailOffMsg   = "password reset by email isn't available yet; please contact your admin"
	resetCodeSentReply = "If that email belongs to a Make A Deal account, we've sent it a 6-digit code. It expires in 10 minutes."
)

func (s *Server) resetCodeHash(userID, code string) string {
	return security.KeyedHash(append([]byte("password-reset:"), s.cfg.JWTSecret...), userID+"|"+code)
}

// newResetCode returns a uniformly random 6-digit code, e.g. "042917".
func newResetCode() (string, error) {
	n, err := rand.Int(rand.Reader, big.NewInt(1_000_000))
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("%06d", n.Int64()), nil
}

type forgotPasswordReq struct {
	Email string `json:"email"`
}

func (s *Server) handleForgotPassword(w http.ResponseWriter, r *http.Request) {
	var req forgotPasswordReq
	if !decodeJSON(w, r, &req) {
		return
	}
	email := normalizeEmail(req.Email)
	if !strings.Contains(email, "@") || len(email) > 254 {
		writeError(w, http.StatusBadRequest, "please enter your email address")
		return
	}
	if !s.mail.Enabled() {
		writeError(w, http.StatusServiceUnavailable, resetEmailOffMsg)
		return
	}
	reply := map[string]any{"ok": true, "message": resetCodeSentReply, "expires_in_minutes": int(resetCodeTTL.Minutes())}
	ctx := r.Context()

	var id, status string
	err := s.db.QueryRow(ctx, `SELECT id::text, status FROM users WHERE email = $1`, email).Scan(&id, &status)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && status != "active") {
		writeJSON(w, http.StatusOK, reply)
		return
	}
	if err != nil {
		serverError(w, err, "load user")
		return
	}

	code, err := newResetCode()
	if err != nil {
		serverError(w, err, "reset code")
		return
	}
	tx, err := s.db.Begin(ctx)
	if err != nil {
		serverError(w, err, "begin tx")
		return
	}
	defer tx.Rollback(ctx)
	// Serialise requests for this account so the limits hold under bursts.
	// NO KEY UPDATE still lets other rows reference the user (e.g. audit logs).
	if _, err := tx.Exec(ctx, `SELECT 1 FROM users WHERE id = $1 FOR NO KEY UPDATE`, id); err != nil {
		serverError(w, err, "lock user")
		return
	}
	var lastHour int
	var last *time.Time
	if err := tx.QueryRow(ctx, `
		SELECT count(*) FILTER (WHERE created_at > now() - interval '1 hour'), max(created_at)
		FROM password_resets WHERE user_id = $1`, id).Scan(&lastHour, &last); err != nil {
		serverError(w, err, "reset limits")
		return
	}
	if lastHour >= resetMaxPerHour || (last != nil && time.Since(*last) < resetMinGap) {
		// Same reply: don't reveal that the account exists or was limited.
		_ = tx.Rollback(ctx)
		s.audit(ctx, id, "auth.password_reset_limited", id, nil, s.clientIP(r))
		writeJSON(w, http.StatusOK, reply)
		return
	}
	if _, err := tx.Exec(ctx, `UPDATE password_resets SET used_at = now() WHERE user_id = $1 AND used_at IS NULL`, id); err != nil {
		serverError(w, err, "retire old codes")
		return
	}
	if _, err := tx.Exec(ctx, `
		INSERT INTO password_resets (user_id, code_hash, expires_at, ip) VALUES ($1, $2, now() + $3::interval, $4)`,
		id, s.resetCodeHash(id, code), fmt.Sprintf("%d seconds", int(resetCodeTTL.Seconds())), s.clientIP(r)); err != nil {
		serverError(w, err, "save code")
		return
	}
	if err := tx.Commit(ctx); err != nil {
		serverError(w, err, "commit")
		return
	}
	s.audit(ctx, id, "auth.password_reset_requested", id, nil, s.clientIP(r))

	go func(to, code string) {
		sendCtx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
		defer cancel()
		msg := mail.Message{
			Title:   "Your password reset code",
			Intro:   "Use this code to set a new password for your Make A Deal account:",
			Code:    code,
			Expiry:  "It expires in 10 minutes and can be used once.",
			Warning: "If you didn't ask to reset your password, you can ignore this email. Your password stays the same. Never share this code with anyone.",
		}
		if err := s.mail.Send(sendCtx, to, "Your Make A Deal password reset code", msg); err != nil {
			log.Printf("password reset email failed for user %s: %v", id, err)
		}
	}(email, code)

	writeJSON(w, http.StatusOK, reply)
}

type resetPasswordReq struct {
	Email       string `json:"email"`
	Code        string `json:"code"`
	NewPassword string `json:"new_password"`
}

func (s *Server) handleResetPassword(w http.ResponseWriter, r *http.Request) {
	var req resetPasswordReq
	if !decodeJSON(w, r, &req) {
		return
	}
	email := normalizeEmail(req.Email)
	code := strings.Map(func(c rune) rune {
		if c == ' ' || c == '-' {
			return -1
		}
		return c
	}, req.Code)
	if len(code) != 6 || strings.Trim(code, "0123456789") != "" {
		writeError(w, http.StatusBadRequest, "please enter the 6-digit code from the email")
		return
	}
	if msg := validatePassword(req.NewPassword); msg != "" {
		writeError(w, http.StatusBadRequest, msg)
		return
	}
	ctx := r.Context()

	var id string
	err := s.db.QueryRow(ctx, `SELECT id::text FROM users WHERE email = $1 AND status = 'active'`, email).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusBadRequest, resetBadCodeMsg)
		return
	}
	if err != nil {
		serverError(w, err, "load user")
		return
	}

	tx, err := s.db.Begin(ctx)
	if err != nil {
		serverError(w, err, "begin tx")
		return
	}
	defer tx.Rollback(ctx)
	var resetID, codeHash string
	var attempts int
	err = tx.QueryRow(ctx, `
		SELECT id::text, code_hash, attempts FROM password_resets
		WHERE user_id = $1 AND used_at IS NULL AND expires_at > now()
		ORDER BY created_at DESC LIMIT 1 FOR UPDATE`, id).Scan(&resetID, &codeHash, &attempts)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && attempts >= resetMaxAttempts) {
		writeError(w, http.StatusBadRequest, resetBadCodeMsg)
		return
	}
	if err != nil {
		serverError(w, err, "load code")
		return
	}
	if !hmac.Equal([]byte(codeHash), []byte(s.resetCodeHash(id, code))) {
		// Count the wrong try; the 5th one retires the code.
		if _, err := tx.Exec(ctx, `
			UPDATE password_resets SET attempts = attempts + 1,
			       used_at = CASE WHEN attempts + 1 >= $2 THEN now() ELSE used_at END
			WHERE id = $1`, resetID, resetMaxAttempts); err != nil {
			serverError(w, err, "count attempt")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			serverError(w, err, "commit")
			return
		}
		s.audit(ctx, id, "auth.password_reset_bad_code", id, nil, s.clientIP(r))
		left := resetMaxAttempts - attempts - 1
		msg := resetBadCodeMsg
		switch {
		case left == 1:
			msg = "that code is wrong; 1 try left"
		case left > 1:
			msg = fmt.Sprintf("that code is wrong; %d tries left", left)
		}
		writeError(w, http.StatusBadRequest, msg)
		return
	}

	newHash, err := security.HashPassword(req.NewPassword)
	if err != nil {
		serverError(w, err, "hash password")
		return
	}
	// The code arrived by email, so the address is proven too.
	if _, err := tx.Exec(ctx, `
		UPDATE users SET password_hash = $2, failed_logins = 0, locked_until = NULL,
		       email_verified = true, updated_at = now()
		WHERE id = $1`, id, newHash); err != nil {
		serverError(w, err, "update password")
		return
	}
	if _, err := tx.Exec(ctx, `UPDATE password_resets SET used_at = now() WHERE user_id = $1 AND used_at IS NULL`, id); err != nil {
		serverError(w, err, "use code")
		return
	}
	if _, err := tx.Exec(ctx, `UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`, id); err != nil {
		serverError(w, err, "revoke sessions")
		return
	}
	if err := tx.Commit(ctx); err != nil {
		serverError(w, err, "commit")
		return
	}
	s.audit(ctx, id, "auth.password_reset", id, nil, s.clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}
