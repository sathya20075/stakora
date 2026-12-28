package api

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"golang.org/x/oauth2"

	"makeadeal/internal/security"
)

const (
	refreshCookieName = "xc_refresh"
	refreshCookiePath = "/api/auth"
	oauthCookieName   = "xc_oauth"
	oauthCookiePath   = "/api/auth/oauth"
	maxFailedLogins   = 5
	invalidLoginMsg   = "invalid username/email or password"
)

type userDTO struct {
	ID            string    `json:"id"`
	CryptoID      string    `json:"crypto_id"` // internal crypto ID, e.g. STK7K3M9Q2P
	Username      *string   `json:"username"`
	Email         string    `json:"email"`
	FullName      string    `json:"full_name"`
	FirstName     *string   `json:"first_name"`
	LastName      *string   `json:"last_name"`
	Phone         *string   `json:"phone"`
	Role          string    `json:"role"`
	Status        string    `json:"status"`
	EmailVerified bool      `json:"email_verified"`
	HasPassword   bool      `json:"has_password"`
	HasTxnPw      bool      `json:"has_txn_password"` // Coin Transfer transaction password is set
	GoogleLinked  bool      `json:"google_linked"`
	Country       *string   `json:"country"`
	Sponsor       *string   `json:"sponsor_username"` // who referred / created this user
	SponsorName   *string   `json:"sponsor_name"`
	HasSponsor    bool      `json:"has_sponsor"`
	DateOfBirth   *string   `json:"date_of_birth"`
	PlacedUnder   *string   `json:"placed_under"`   // binary-tree parent's username
	PlacementSide *string   `json:"placement_side"` // L | R
	CreatedAt     time.Time `json:"created_at"`
}

type authResponse struct {
	AccessToken string    `json:"access_token"`
	ExpiresAt   time.Time `json:"expires_at"`
	User        *userDTO  `json:"user"`
	// RefreshToken is only returned to the mobile app (X-Client: stakora-app), which
	// keeps it in the phone's secure storage. Browsers get an HttpOnly cookie instead.
	RefreshToken string `json:"refresh_token,omitempty"`
}

func (s *Server) loadUser(ctx context.Context, q dbtx, id string) (*userDTO, error) {
	u := &userDTO{}
	err := q.QueryRow(ctx, `
		SELECT u.id::text, u.crypto_id, u.username, u.email, u.full_name, u.first_name, u.last_name, u.phone, u.role, u.status, u.email_verified,
		       u.password_hash IS NOT NULL, u.txn_password_hash IS NOT NULL, u.google_sub IS NOT NULL,
		       u.country,
		       sp.username,
		       COALESCE(NULLIF(btrim(COALESCE(sp.first_name, '') || ' ' || COALESCE(sp.last_name, '')), ''), sp.full_name),
		       u.sponsor_id IS NOT NULL,
		       to_char(u.date_of_birth, 'YYYY-MM-DD'), pp.username, u.placement_side, u.created_at
		FROM users u
		LEFT JOIN users sp ON sp.id = u.sponsor_id
		LEFT JOIN users pp ON pp.id = u.placement_parent_id
		WHERE u.id = $1`, id).
		Scan(&u.ID, &u.CryptoID, &u.Username, &u.Email, &u.FullName, &u.FirstName, &u.LastName, &u.Phone, &u.Role, &u.Status, &u.EmailVerified,
			&u.HasPassword, &u.HasTxnPw, &u.GoogleLinked, &u.Country,
			&u.Sponsor, &u.SponsorName, &u.HasSponsor, &u.DateOfBirth, &u.PlacedUnder, &u.PlacementSide, &u.CreatedAt)
	return u, err
}

// issueSession stores a new hashed refresh token (rotating within familyID when
// given), sets it as an HttpOnly cookie, and returns a short-lived access JWT.
func (s *Server) issueSession(ctx context.Context, q dbtx, w http.ResponseWriter, r *http.Request, userID string, familyID *string) (*authResponse, error) {
	raw := security.RandomToken(32)
	exp := time.Now().Add(s.cfg.RefreshTokenTTL)
	ua := r.UserAgent()
	if len(ua) > 255 {
		ua = ua[:255]
	}
	_, err := q.Exec(ctx, `
		INSERT INTO refresh_tokens (user_id, token_hash, family_id, expires_at, user_agent, ip)
		VALUES ($1, $2, COALESCE($3::uuid, gen_random_uuid()), $4, $5, $6)`,
		userID, security.HashToken(raw), familyID, exp, ua, s.clientIP(r))
	if err != nil {
		return nil, err
	}
	native := isNativeApp(r)
	if !native {
		http.SetCookie(w, &http.Cookie{
			Name:     refreshCookieName,
			Value:    raw,
			Path:     refreshCookiePath,
			Expires:  exp,
			MaxAge:   int(s.cfg.RefreshTokenTTL.Seconds()),
			HttpOnly: true,
			Secure:   s.cfg.CookieSecure,
			SameSite: http.SameSiteStrictMode,
		})
	}
	access, accessExp, err := s.jwt.Issue(userID)
	if err != nil {
		return nil, err
	}
	user, err := s.loadUser(ctx, q, userID)
	if err != nil {
		return nil, err
	}
	resp := &authResponse{AccessToken: access, ExpiresAt: accessExp, User: user}
	if native {
		resp.RefreshToken = raw
	}
	return resp, nil
}

func (s *Server) clearCookie(w http.ResponseWriter, name, path string) {
	http.SetCookie(w, &http.Cookie{
		Name: name, Value: "", Path: path, MaxAge: -1,
		HttpOnly: true, Secure: s.cfg.CookieSecure, SameSite: http.SameSiteStrictMode,
	})
}

// ---------- Mobile app sessions ----------

const (
	nativeClientHeader = "X-Client"
	nativeClientValue  = "stakora-app"
	refreshHeaderName  = "X-Refresh-Token"
)

// isNativeApp reports a request from the Android/iOS app. The app gets its
// refresh token in the JSON body and sends it back in X-Refresh-Token; it never
// uses cookies, so cookie-based CSRF does not apply to it. Browsers can only send
// this custom header cross-origin after a CORS preflight, which is limited to the
// app's own origins.
func isNativeApp(r *http.Request) bool {
	return r.Header.Get(nativeClientHeader) == nativeClientValue
}

// refreshTokenFrom returns the caller's refresh token: from X-Refresh-Token for
// the app, or from the HttpOnly cookie (same-origin only) for the website.
func (s *Server) refreshTokenFrom(w http.ResponseWriter, r *http.Request) (string, bool) {
	if isNativeApp(r) {
		raw := r.Header.Get(refreshHeaderName)
		if raw == "" || len(raw) > 200 {
			writeError(w, http.StatusUnauthorized, "no active session")
			return "", false
		}
		return raw, true
	}
	if !s.sameOrigin(r) {
		writeError(w, http.StatusForbidden, "invalid origin")
		return "", false
	}
	c, err := r.Cookie(refreshCookieName)
	if err != nil || c.Value == "" {
		writeError(w, http.StatusUnauthorized, "no active session")
		return "", false
	}
	return c.Value, true
}

// ---------- Register / Login ----------

// handleRegisterClosed: users cannot create their own accounts. One of the two
// admins creates every account (Add user) and shares the credentials.
func (s *Server) handleRegisterClosed(w http.ResponseWriter, r *http.Request) {
	writeError(w, http.StatusForbidden, registrationClosedMsg)
}

const registrationClosedMsg = "registration is closed: accounts are created by an administrator"

type loginReq struct {
	Login    string `json:"login"` // username or email
	Email    string `json:"email"` // older clients
	Password string `json:"password"`
	Code     string `json:"code"` // admins: the emailed sign-in code
}

func (s *Server) handleLogin(w http.ResponseWriter, r *http.Request) {
	var req loginReq
	if !decodeJSON(w, r, &req) {
		return
	}
	ctx := r.Context()
	login := req.Login
	if strings.TrimSpace(login) == "" {
		login = req.Email
	}
	// Usernames cannot contain "@", so this is unambiguous.
	column, key := "username", normalizeUsername(login)
	if strings.Contains(login, "@") {
		column, key = "email", normalizeEmail(login)
	}

	var (
		id, status, email string
		role              string
		hash              *string
		lockedUntil       *time.Time
		verified          bool
	)
	err := s.db.QueryRow(ctx,
		`SELECT id::text, password_hash, status, locked_until, email, email_verified, role FROM users WHERE `+column+` = $1`, key).
		Scan(&id, &hash, &status, &lockedUntil, &email, &verified, &role)
	if errors.Is(err, pgx.ErrNoRows) {
		security.BurnPasswordCheck(req.Password)
		writeError(w, http.StatusUnauthorized, invalidLoginMsg)
		return
	}
	if err != nil {
		serverError(w, err, "load user")
		return
	}
	if lockedUntil != nil && lockedUntil.After(time.Now()) {
		writeError(w, http.StatusTooManyRequests, "too many failed attempts; account temporarily locked, try again later")
		return
	}
	if hash == nil || !security.VerifyPassword(req.Password, *hash) {
		if hash == nil {
			security.BurnPasswordCheck(req.Password)
		}
		s.countFailedLogin(ctx, id)
		s.audit(ctx, id, "auth.login_failed", id, nil, s.clientIP(r))
		writeError(w, http.StatusUnauthorized, invalidLoginMsg)
		return
	}
	if status != "active" {
		writeError(w, http.StatusForbidden, "this account has been suspended")
		return
	}
	if !verified {
		s.audit(ctx, id, "auth.login_not_activated", id, nil, s.clientIP(r))
		notActivatedError(w, email)
		return
	}
	if isAdminRole(role) && s.adminLoginCodeOn() { // see admin_login.go
		if strings.TrimSpace(req.Code) == "" {
			s.sendLoginCode(ctx, w, r, id, email)
			return
		}
		if !s.checkLoginCode(ctx, w, r, id, email, req.Code) {
			return
		}
	}
	_, _ = s.db.Exec(ctx, `UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = $1`, id)

	resp, err := s.issueSession(ctx, s.db, w, r, id, nil)
	if err != nil {
		serverError(w, err, "issue session")
		return
	}
	s.audit(ctx, id, "auth.login", id, nil, s.clientIP(r))
	writeJSON(w, http.StatusOK, resp)
}

// ---------- Refresh (rotation + reuse detection) / Logout ----------

func (s *Server) handleRefresh(w http.ResponseWriter, r *http.Request) {
	raw, ok := s.refreshTokenFrom(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	tx, err := s.db.Begin(ctx)
	if err != nil {
		serverError(w, err, "begin tx")
		return
	}
	defer tx.Rollback(ctx)

	var (
		tokenID, userID, familyID, status string
		expiresAt                         time.Time
		revokedAt                         *time.Time
	)
	err = tx.QueryRow(ctx, `
		SELECT rt.id::text, rt.user_id::text, rt.family_id::text, rt.expires_at, rt.revoked_at, u.status
		FROM refresh_tokens rt JOIN users u ON u.id = rt.user_id
		WHERE rt.token_hash = $1
		FOR UPDATE OF rt`, security.HashToken(raw)).
		Scan(&tokenID, &userID, &familyID, &expiresAt, &revokedAt, &status)
	if errors.Is(err, pgx.ErrNoRows) {
		s.clearCookie(w, refreshCookieName, refreshCookiePath)
		writeError(w, http.StatusUnauthorized, "session expired")
		return
	}
	if err != nil {
		serverError(w, err, "load refresh token")
		return
	}

	if revokedAt != nil {
		// A rotated-out token was replayed. Allow a short grace window for
		// concurrent refreshes (e.g. two tabs); otherwise assume theft and kill the family.
		if time.Since(*revokedAt) > 30*time.Second {
			_, _ = tx.Exec(ctx, `UPDATE refresh_tokens SET revoked_at = now() WHERE family_id = $1 AND revoked_at IS NULL`, familyID)
			_ = tx.Commit(ctx)
			s.audit(ctx, userID, "auth.refresh_token_reuse", familyID, nil, s.clientIP(r))
			s.clearCookie(w, refreshCookieName, refreshCookiePath)
		}
		writeError(w, http.StatusUnauthorized, "session expired")
		return
	}
	if time.Now().After(expiresAt) || status != "active" {
		_, _ = tx.Exec(ctx, `UPDATE refresh_tokens SET revoked_at = now() WHERE id = $1`, tokenID)
		_ = tx.Commit(ctx)
		s.clearCookie(w, refreshCookieName, refreshCookiePath)
		writeError(w, http.StatusUnauthorized, "session expired")
		return
	}

	if _, err := tx.Exec(ctx, `UPDATE refresh_tokens SET revoked_at = now() WHERE id = $1`, tokenID); err != nil {
		serverError(w, err, "revoke token")
		return
	}
	resp, err := s.issueSession(ctx, tx, w, r, userID, &familyID)
	if err != nil {
		serverError(w, err, "issue session")
		return
	}
	if err := tx.Commit(ctx); err != nil {
		serverError(w, err, "commit")
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleLogout(w http.ResponseWriter, r *http.Request) {
	raw := ""
	if isNativeApp(r) {
		raw = r.Header.Get(refreshHeaderName)
	} else {
		if !s.sameOrigin(r) {
			writeError(w, http.StatusForbidden, "invalid origin")
			return
		}
		if c, err := r.Cookie(refreshCookieName); err == nil {
			raw = c.Value
		}
	}
	if raw != "" {
		_, _ = s.db.Exec(r.Context(),
			`UPDATE refresh_tokens SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL`,
			security.HashToken(raw))
	}
	s.clearCookie(w, refreshCookieName, refreshCookiePath)
	w.WriteHeader(http.StatusNoContent)
}

// ---------- Google OAuth 2.0 / OIDC (Authorization Code + PKCE) ----------

func (s *Server) handleGoogleStart(w http.ResponseWriter, r *http.Request) {
	if s.google == nil {
		writeError(w, http.StatusNotImplemented, "Google sign-in is not configured")
		return
	}
	state := security.RandomToken(24)
	verifier := oauth2.GenerateVerifier()
	http.SetCookie(w, &http.Cookie{
		Name:     oauthCookieName,
		Value:    state + "." + verifier,
		Path:     oauthCookiePath,
		MaxAge:   600,
		HttpOnly: true,
		Secure:   s.cfg.CookieSecure,
		SameSite: http.SameSiteLaxMode, // must survive the top-level redirect back from Google
	})
	authURL := s.google.AuthCodeURL(state,
		oauth2.S256ChallengeOption(verifier),
		oauth2.SetAuthURLParam("prompt", "select_account"))
	http.Redirect(w, r, authURL, http.StatusFound)
}

type googleUserInfo struct {
	Sub           string `json:"sub"`
	Email         string `json:"email"`
	EmailVerified bool   `json:"email_verified"`
	Name          string `json:"name"`
}

func (s *Server) handleGoogleCallback(w http.ResponseWriter, r *http.Request) {
	fail := func(msg string) {
		http.Redirect(w, r, s.cfg.FrontendURL+"/login?error="+url.QueryEscape(msg), http.StatusFound)
	}
	if s.google == nil {
		fail("Google sign-in is not configured")
		return
	}
	c, err := r.Cookie(oauthCookieName)
	s.clearCookie(w, oauthCookieName, oauthCookiePath)
	if err != nil {
		fail("Sign-in session expired, please try again")
		return
	}
	state, verifier, ok := strings.Cut(c.Value, ".")
	q := r.URL.Query()
	if !ok || subtle.ConstantTimeCompare([]byte(state), []byte(q.Get("state"))) != 1 {
		fail("Invalid sign-in state, please try again")
		return
	}
	if q.Get("error") != "" || q.Get("code") == "" {
		fail("Google sign-in was cancelled")
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	tok, err := s.google.Exchange(ctx, q.Get("code"), oauth2.VerifierOption(verifier))
	if err != nil {
		slog.Warn("google exchange failed", "err", err)
		fail("Could not complete Google sign-in")
		return
	}
	info, err := fetchGoogleUser(ctx, s.google.Client(ctx, tok))
	if err != nil {
		slog.Warn("google userinfo failed", "err", err)
		fail("Could not read your Google profile")
		return
	}
	if !info.EmailVerified || info.Sub == "" {
		fail("Your Google email address is not verified")
		return
	}

	userID, err := s.upsertGoogleUser(ctx, info)
	if errors.Is(err, errNoAccount) {
		fail("No account exists for this Google email. Accounts are created by an administrator.")
		return
	}
	if errors.Is(err, errBlocked) {
		fail("This account has been suspended")
		return
	}
	if err != nil {
		slog.Error("google upsert failed", "err", err)
		fail("Sign-in failed, please try again")
		return
	}
	s.PromoteBootstrapAdmins(ctx)
	if _, err := s.issueSession(ctx, s.db, w, r, userID, nil); err != nil {
		slog.Error("issue session failed", "err", err)
		fail("Sign-in failed, please try again")
		return
	}
	s.audit(ctx, userID, "auth.login_google", userID, nil, s.clientIP(r))
	http.Redirect(w, r, s.cfg.FrontendURL+"/oauth/callback", http.StatusFound)
}

var (
	errBlocked   = errors.New("user blocked")
	errNoAccount = errors.New("no account for this Google email")
)

func fetchGoogleUser(ctx context.Context, client *http.Client) (*googleUserInfo, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://openidconnect.googleapis.com/v1/userinfo", nil)
	if err != nil {
		return nil, err
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, errors.New("userinfo status " + resp.Status)
	}
	var info googleUserInfo
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<16)).Decode(&info); err != nil {
		return nil, err
	}
	info.Email = normalizeEmail(info.Email)
	return &info, nil
}

// upsertGoogleUser finds the user by Google subject, else links by verified email.
// It never creates accounts: only admins do (Add user).
//
// Pre-hijack protection: if we link to an existing account whose email was never
// verified, someone else may have registered it first with a password. Google has
// now proven ownership, so we drop that password and revoke all sessions.
func (s *Server) upsertGoogleUser(ctx context.Context, info *googleUserInfo) (string, error) {
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return "", err
	}
	defer tx.Rollback(ctx)

	var id, status string
	var verified bool
	err = tx.QueryRow(ctx, `SELECT id::text, status FROM users WHERE google_sub = $1`, info.Sub).Scan(&id, &status)
	if errors.Is(err, pgx.ErrNoRows) {
		err = tx.QueryRow(ctx, `SELECT id::text, status, email_verified FROM users WHERE email = $1 FOR UPDATE`, info.Email).
			Scan(&id, &status, &verified)
		switch {
		case errors.Is(err, pgx.ErrNoRows):
			// Google can only sign in to accounts an admin has created.
			return "", errNoAccount
		case err != nil:
			return "", err
		default:
			if !verified {
				if _, err := tx.Exec(ctx, `UPDATE users SET password_hash = NULL WHERE id = $1`, id); err != nil {
					return "", err
				}
				if _, err := tx.Exec(ctx, `UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`, id); err != nil {
					return "", err
				}
			}
			if _, err := tx.Exec(ctx,
				`UPDATE users SET google_sub = $2, email_verified = true, updated_at = now() WHERE id = $1`, id, info.Sub); err != nil {
				return "", err
			}
		}
	} else if err != nil {
		return "", err
	}
	if status != "active" {
		return "", errBlocked
	}
	return id, tx.Commit(ctx)
}
