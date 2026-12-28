package api

import (
	"context"
	"errors"
	"net/http"

	"makeadeal/internal/mail"
)

// ---------- Second sign-in step for admins ----------
//
// After the right password, an admin or the Super Admin must also enter a
// 6-digit code emailed to them. POST /api/auth/login answers 403 with
// code "login_code_required" and emails the code; the client sends the same
// login and password again with "code". Limits are those of every emailed code
// (10 minutes, 5 tries, 30 seconds apart, 10 an hour), and a wrong code also
// counts towards the sign-in lock.
//
// Google sign-in needs no code: it already proves the same mailbox. The step is
// off while email isn't configured, or with ADMIN_LOGIN_CODE=false, the way
// back in if the mail account stops working.

const (
	otpPurposeLogin       = "admin_login"
	loginCodeRequiredCode = "login_code_required"
)

func (s *Server) adminLoginCodeOn() bool { return s.cfg.AdminLoginCode && s.mail.Enabled() }

func loginCodeError(w http.ResponseWriter, status int, msg, email string) {
	writeJSON(w, status, map[string]any{"error": msg, "code": loginCodeRequiredCode, "sent_to": maskEmail(email)})
}

// sendLoginCode emails a new code and answers the request.
func (s *Server) sendLoginCode(ctx context.Context, w http.ResponseWriter, r *http.Request, userID, email string) {
	ip := s.clientIP(r)
	ask := func() {
		loginCodeError(w, http.StatusForbidden, "enter the 6-digit code we emailed to "+maskEmail(email)+" to finish signing in", email)
	}
	code, err := s.issueOTP(ctx, r, userID, otpPurposeLogin, otpFor{})
	if errors.Is(err, errOTPLimited) {
		var live bool // the last code can still be used
		if err := s.db.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM email_otps
			WHERE user_id = $1 AND purpose = $2 AND used_at IS NULL AND expires_at > now())`, userID, otpPurposeLogin).Scan(&live); err != nil {
			serverError(w, err, "live code")
			return
		}
		if live {
			ask()
			return
		}
		writeError(w, http.StatusTooManyRequests, "too many sign-in codes were requested; please wait a while and try again")
		return
	}
	if err != nil {
		serverError(w, err, "issue sign-in code")
		return
	}
	if !s.sendCodeNow(ctx, userID, otpPurposeLogin, email, "Your Make A Deal sign-in code", mail.Message{
		Title:  "Your admin sign-in code",
		Intro:  "Someone signed in to your admin account with your password. If it was you, use this code to finish:",
		Code:   code,
		Expiry: "It expires in 10 minutes and works once.",
		Warning: "If it wasn't you, someone knows your password: don't share this code, and change your " +
			"password now.",
	}) {
		writeError(w, http.StatusBadGateway, errCodeEmailMsg)
		return
	}
	s.audit(ctx, userID, "auth.login_code_sent", userID, nil, ip)
	ask()
}

// countFailedLogin adds a failed try; every maxFailedLogins lock the account for 15 minutes.
func (s *Server) countFailedLogin(ctx context.Context, userID string) {
	_, _ = s.db.Exec(ctx, `
		UPDATE users SET
		  failed_logins = CASE WHEN failed_logins + 1 >= $2 THEN 0 ELSE failed_logins + 1 END,
		  locked_until  = CASE WHEN failed_logins + 1 >= $2 THEN now() + interval '15 minutes' ELSE locked_until END
		WHERE id = $1`, userID, maxFailedLogins)
}

// checkLoginCode verifies and uses up the code; otherwise it answers the
// request and returns false.
func (s *Server) checkLoginCode(ctx context.Context, w http.ResponseWriter, r *http.Request, userID, email, code string) bool {
	msg := "enter the 6-digit code we emailed you"
	if code = cleanCode(code); validCode(code) {
		tx, err := s.db.Begin(ctx)
		if err != nil {
			serverError(w, err, "begin tx")
			return false
		}
		defer tx.Rollback(ctx)
		if msg, err = s.checkOTP(ctx, tx, userID, otpPurposeLogin, code, otpFor{}); err != nil {
			serverError(w, err, "check sign-in code")
			return false
		}
		if msg == "" {
			if err := tx.Commit(ctx); err != nil {
				serverError(w, err, "commit")
				return false
			}
			return true
		}
		tx.Rollback(ctx)
		s.countFailedLogin(ctx, userID)
		s.audit(ctx, userID, "auth.login_bad_code", userID, nil, s.clientIP(r))
	}
	loginCodeError(w, http.StatusUnauthorized, msg, email)
	return false
}
