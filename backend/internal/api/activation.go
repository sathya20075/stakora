package api

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"makeadeal/internal/mail"
	"makeadeal/internal/security"
)

// Email activation: a new member can't sign in until they open the link emailed
// to their address and choose their own password there. Whoever added them never
// knows it.
//
// - The link carries a 256-bit random token; only its SHA-256 is stored.
// - A link lasts 48 hours and works once. Sending a new link retires the
//   older ones, and a link only works for the address it was sent to.
// - "Send me a new link" answers the same whether or not the account exists,
//   so it can't be used to find out who has an account. At most one link a
//   minute and 5 an hour per account.
// - Resetting the password by email also activates the account, since it
//   proves the member reads that mailbox.

const (
	activationTTL        = 48 * time.Hour
	activationMinGap     = time.Minute
	activationMaxPerHour = 5
	activationBadLinkMsg = "this activation link is invalid or has expired; ask for a new one on the sign-in page"
	activationResendMsg  = "If that account is waiting for activation, we've emailed it a new activation link. It works for 48 hours. Please check your spam folder too."
	notActivatedCode     = "email_not_verified"
)

// activationLimited reports whether another link for this account would break
// the sending limits. Call it with the user row locked.
func activationLimited(ctx context.Context, q dbtx, userID string) (bool, error) {
	var lastHour int
	var last *time.Time
	if err := q.QueryRow(ctx, `
		SELECT count(*) FILTER (WHERE created_at > now() - interval '1 hour'), max(created_at)
		FROM email_activations WHERE user_id = $1`, userID).Scan(&lastHour, &last); err != nil {
		return false, err
	}
	return lastHour >= activationMaxPerHour || (last != nil && time.Since(*last) < activationMinGap), nil
}

// newActivation retires the account's older links and stores a new one,
// returning the raw token for the email.
func (s *Server) newActivation(ctx context.Context, q dbtx, userID, email, ip string) (string, error) {
	if _, err := q.Exec(ctx, `UPDATE email_activations SET used_at = now() WHERE user_id = $1 AND used_at IS NULL`, userID); err != nil {
		return "", err
	}
	token := security.RandomToken(32)
	_, err := q.Exec(ctx, `
		INSERT INTO email_activations (user_id, email, token_hash, expires_at, ip)
		VALUES ($1, $2, $3, now() + $4::interval, $5)`,
		userID, email, security.HashToken(token), fmt.Sprintf("%d seconds", int(activationTTL.Seconds())), ip)
	return token, err
}

// sendActivationEmail emails the link in the background.
func (s *Server) sendActivationEmail(userID, to, name, username, token string) {
	link := s.cfg.FrontendURL + "/activate?token=" + url.QueryEscape(token)
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
		defer cancel()
		msg := mail.Message{
			Title:     "Activate your account",
			Hello:     name,
			Intro:     "A Make A Deal account has been created for you" + usernameNote(username) + ". Please choose your password to activate it.",
			LinkLabel: "Choose your password",
			LinkURL:   link,
			Expiry:    "The link works once and expires in 48 hours.",
			Warning: "Whoever added you will never need your password, so please don't share it. " +
				"If you weren't expecting this email, you can ignore it and the account stays inactive.",
		}
		if err := s.mail.Send(ctx, to, "Activate your Make A Deal account", msg); err != nil {
			log.Printf("activation email failed for user %s: %v", userID, err)
		}
	}()
}

func usernameNote(username string) string {
	if username == "" {
		return ""
	}
	return " (username: " + username + ")"
}

// notActivatedError is the sign-in answer for an account that isn't active yet.
// It is only given after the right password, so it reveals nothing new.
func notActivatedError(w http.ResponseWriter, email string) {
	writeJSON(w, http.StatusForbidden, map[string]any{
		"error": "please activate your account first: open the activation link we emailed to " + maskEmail(email) +
			" (check your spam folder too), or ask for a new link below",
		"code": notActivatedCode,
	})
}

// ---------- POST /api/auth/activate/check and /api/auth/activate ----------

type activateReq struct {
	Token           string `json:"token"`
	Password        string `json:"password"`
	ConfirmPassword string `json:"confirm_password"`
}

type activation struct {
	userID, username string
	alreadyActive    bool
}

// openActivation finds the account a link belongs to and locks it, or answers
// the request and returns nil when the link can't be used.
func openActivation(ctx context.Context, tx pgx.Tx, w http.ResponseWriter, token string) *activation {
	token = strings.TrimSpace(token)
	if len(token) < 20 || len(token) > 100 {
		writeError(w, http.StatusBadRequest, activationBadLinkMsg)
		return nil
	}
	var a activation
	var sentTo, email, status string
	var expired, used, verified bool
	err := tx.QueryRow(ctx, `
		SELECT a.user_id::text, a.email, u.email, u.status, COALESCE(u.username, ''),
		       a.expires_at <= now(), a.used_at IS NOT NULL, u.email_verified
		FROM email_activations a JOIN users u ON u.id = a.user_id
		WHERE a.token_hash = $1
		FOR UPDATE OF a, u`, security.HashToken(token)).
		Scan(&a.userID, &sentTo, &email, &status, &a.username, &expired, &used, &verified)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusBadRequest, activationBadLinkMsg)
		return nil
	}
	if err != nil {
		serverError(w, err, "load activation")
		return nil
	}
	a.alreadyActive = verified && sentTo == email // opening an old link again is fine
	if a.alreadyActive {
		return &a
	}
	if used || expired || sentTo != email {
		writeError(w, http.StatusBadRequest, activationBadLinkMsg)
		return nil
	}
	if status != "active" {
		writeError(w, http.StatusForbidden, "this account has been suspended")
		return nil
	}
	return &a
}

// handleCheckActivation tells the page whether the link works. It changes
// nothing, so an email scanner opening the link does no harm.
func (s *Server) handleCheckActivation(w http.ResponseWriter, r *http.Request) {
	var req activateReq
	if !decodeJSON(w, r, &req) {
		return
	}
	ctx := r.Context()
	tx, err := s.db.Begin(ctx)
	if err != nil {
		serverError(w, err, "begin tx")
		return
	}
	defer tx.Rollback(ctx)
	if a := openActivation(ctx, tx, w, req.Token); a != nil {
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "already_active": a.alreadyActive, "username": a.username})
	}
}

// handleActivate saves the password the member chose and activates the account.
func (s *Server) handleActivate(w http.ResponseWriter, r *http.Request) {
	var req activateReq
	if !decodeJSON(w, r, &req) {
		return
	}
	ctx := r.Context()
	tx, err := s.db.Begin(ctx)
	if err != nil {
		serverError(w, err, "begin tx")
		return
	}
	defer tx.Rollback(ctx)
	a := openActivation(ctx, tx, w, req.Token)
	if a == nil {
		return
	}
	// The link never changes the password of an account that is already active.
	if a.alreadyActive {
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "already_active": true, "username": a.username})
		return
	}
	if req.Password == "" {
		writeError(w, http.StatusBadRequest, "please choose a password; if you don't see a place for it, refresh the page")
		return
	}
	if msg := validatePassword(req.Password); msg != "" {
		writeError(w, http.StatusBadRequest, msg)
		return
	}
	if req.Password != req.ConfirmPassword {
		writeError(w, http.StatusBadRequest, "passwords do not match")
		return
	}
	hash, err := security.HashPassword(req.Password)
	if err != nil {
		serverError(w, err, "hash password")
		return
	}
	if _, err := tx.Exec(ctx, `UPDATE email_activations SET used_at = now() WHERE user_id = $1 AND used_at IS NULL`, a.userID); err != nil {
		serverError(w, err, "use activation")
		return
	}
	if _, err := tx.Exec(ctx, `
		UPDATE users SET email_verified = true, password_hash = $2, failed_logins = 0, locked_until = NULL, updated_at = now()
		WHERE id = $1`, a.userID, hash); err != nil {
		serverError(w, err, "activate user")
		return
	}
	if err := tx.Commit(ctx); err != nil {
		serverError(w, err, "commit")
		return
	}
	s.audit(ctx, a.userID, "auth.email_activated", a.userID, nil, s.clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "already_active": false, "username": a.username})
}

// ---------- POST /api/auth/activation/resend ----------

type resendActivationReq struct {
	Login string `json:"login"` // username or email
}

func (s *Server) handleResendActivation(w http.ResponseWriter, r *http.Request) {
	var req resendActivationReq
	if !decodeJSON(w, r, &req) {
		return
	}
	login := strings.TrimSpace(req.Login)
	if login == "" || len(login) > 254 {
		writeError(w, http.StatusBadRequest, "please enter your username or email")
		return
	}
	if !s.mail.Enabled() {
		writeError(w, http.StatusServiceUnavailable, "activation emails aren't available right now; please contact your admin")
		return
	}
	reply := map[string]any{"ok": true, "message": activationResendMsg}
	column, key := "username", normalizeUsername(login)
	if strings.Contains(login, "@") {
		column, key = "email", normalizeEmail(login)
	}
	ctx := r.Context()
	tx, err := s.db.Begin(ctx)
	if err != nil {
		serverError(w, err, "begin tx")
		return
	}
	defer tx.Rollback(ctx)
	var id, email, fullName string
	var username *string
	err = tx.QueryRow(ctx, `
		SELECT id::text, email, full_name, username FROM users
		WHERE `+column+` = $1 AND status = 'active' AND NOT email_verified
		FOR NO KEY UPDATE`, key).Scan(&id, &email, &fullName, &username)
	if errors.Is(err, pgx.ErrNoRows) {
		writeJSON(w, http.StatusOK, reply) // same answer: unknown, blocked or already active
		return
	}
	if err != nil {
		serverError(w, err, "load user")
		return
	}
	limited, err := activationLimited(ctx, tx, id)
	if err != nil {
		serverError(w, err, "activation limits")
		return
	}
	if limited {
		_ = tx.Rollback(ctx)
		s.audit(ctx, id, "auth.activation_limited", id, nil, s.clientIP(r))
		writeJSON(w, http.StatusOK, reply)
		return
	}
	token, err := s.newActivation(ctx, tx, id, email, s.clientIP(r))
	if err != nil {
		serverError(w, err, "save activation")
		return
	}
	if err := tx.Commit(ctx); err != nil {
		serverError(w, err, "commit")
		return
	}
	s.audit(ctx, id, "auth.activation_sent", id, map[string]string{"by": "member"}, s.clientIP(r))
	name := ""
	if username != nil {
		name = *username
	}
	s.sendActivationEmail(id, email, fullName, name, token)
	writeJSON(w, http.StatusOK, reply)
}

// ---------- POST /api/admin/users/{id}/activation ----------

// handleAdminResendActivation emails a member a new activation link.
func (s *Server) handleAdminResendActivation(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	if !s.mail.Enabled() {
		writeError(w, http.StatusServiceUnavailable, "email isn't set up on the server, so activation links can't be sent")
		return
	}
	ctx := r.Context()
	tx, err := s.db.Begin(ctx)
	if err != nil {
		serverError(w, err, "begin tx")
		return
	}
	defer tx.Rollback(ctx)
	var email, fullName, status string
	var username *string
	var verified bool
	err = tx.QueryRow(ctx, `SELECT email, full_name, username, status, email_verified FROM users WHERE id = $1 FOR NO KEY UPDATE`, id).
		Scan(&email, &fullName, &username, &status, &verified)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusNotFound, "user not found")
		return
	}
	if err != nil {
		serverError(w, err, "load user")
		return
	}
	if verified {
		writeError(w, http.StatusBadRequest, "this account is already activated")
		return
	}
	if status != "active" {
		writeError(w, http.StatusBadRequest, "this account is blocked; unblock it first")
		return
	}
	limited, err := activationLimited(ctx, tx, id)
	if err != nil {
		serverError(w, err, "activation limits")
		return
	}
	if limited {
		writeError(w, http.StatusTooManyRequests, "an activation link was sent very recently; please wait a minute and try again")
		return
	}
	token, err := s.newActivation(ctx, tx, id, email, s.clientIP(r))
	if err != nil {
		serverError(w, err, "save activation")
		return
	}
	if err := tx.Commit(ctx); err != nil {
		serverError(w, err, "commit")
		return
	}
	s.audit(ctx, currentUser(r).ID, "admin.activation_sent", id, nil, s.clientIP(r))
	name := ""
	if username != nil {
		name = *username
	}
	s.sendActivationEmail(id, email, fullName, name, token)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "message": "A new activation link was emailed to " + email + "."})
}
