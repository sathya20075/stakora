// Package api contains the HTTP server, routes, middleware and handlers.
package api

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"golang.org/x/oauth2"
	"golang.org/x/oauth2/google"

	"makeadeal/internal/config"
	"makeadeal/internal/mail"
	"makeadeal/internal/security"
)

type Server struct {
	cfg         *config.Config
	db          *pgxpool.Pool
	jwt         *security.JWTManager
	google      *oauth2.Config
	authLimiter *RateLimiter
	apiLimiter  *RateLimiter
	wallet      *walletRPC // nil = on-chain deposits off
	chain       chainState
	mail        *mail.Sender   // forgot-password emails; not Enabled() = off
	assistant   *helpAssistant // help chat; nil = off (no ANTHROPIC_API_KEY)
}

// dbtx is satisfied by both *pgxpool.Pool and pgx.Tx.
type dbtx interface {
	Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
}

func New(cfg *config.Config, pool *pgxpool.Pool) (*Server, error) {
	s := &Server{
		cfg: cfg,
		db:  pool,
		jwt: security.NewJWTManager(cfg.JWTSecret, "makeadeal", cfg.AccessTokenTTL),
	}
	if cfg.GoogleClientID != "" && cfg.GoogleClientSecret != "" {
		s.google = &oauth2.Config{
			ClientID:     cfg.GoogleClientID,
			ClientSecret: cfg.GoogleClientSecret,
			RedirectURL:  cfg.GoogleRedirectURL,
			Scopes:       []string{"openid", "email", "profile"},
			Endpoint:     google.Endpoint,
		}
	}
	s.mail = &mail.Sender{
		Host: cfg.SMTPHost, Port: cfg.SMTPPort, Username: cfg.SMTPUsername, Password: cfg.SMTPPassword,
		From: cfg.MailFrom, FromName: cfg.MailFromName,
	}
	if !s.adminLoginCodeOn() {
		slog.Warn("admin sign-in codes are OFF: admins sign in with only a password", "ADMIN_LOGIN_CODE", cfg.AdminLoginCode, "email", s.mail.Enabled())
	}
	s.assistant = newHelpAssistant(cfg)
	// Automatic on-chain deposits work only for Beldex (through the beldex node
	// service). With SOL as the coin they stay off and deposits are verified by hand.
	if cfg.BDXGateURL != "" && coinSymbol == legacyCoin {
		s.wallet = &walletRPC{url: cfg.BDXGateURL, token: cfg.BDXGateToken, hc: &http.Client{Timeout: 90 * time.Second}}
	} else if cfg.BDXGateURL != "" {
		slog.Info("BDX_GATE_URL is set but the platform coin is " + coinSymbol + "; Beldex on-chain deposits stay off (the beldex service and BDX_GATE_* variables can be removed)")
	}
	// Burst = half the per-minute rate (min 5 / 60), e.g. auth 10/min burst 5.
	s.authLimiter = NewRateLimiter(cfg.AuthRatePerMin, max(5, int(cfg.AuthRatePerMin/2)), s.clientIP)
	s.apiLimiter = NewRateLimiter(cfg.APIRatePerMin, max(60, int(cfg.APIRatePerMin/5)), s.clientIP)
	return s, nil
}

// PromoteBootstrapAdmins gives the admin role to every account whose email is
// listed in ADMIN_EMAILS. Called at startup and after each new registration, so
// the first admin of a fresh deployment needs no database or shell access.
func (s *Server) PromoteBootstrapAdmins(ctx context.Context) {
	if len(s.cfg.AdminEmails) == 0 {
		return
	}
	// One email at a time: the database allows at most 2 admins, and a refused
	// promotion must not block the others.
	for _, email := range s.cfg.AdminEmails {
		tag, err := s.db.Exec(ctx,
			`UPDATE users SET role = 'admin', updated_at = now() WHERE email = $1 AND role = 'user'`, email)
		if isMaxAdminsError(err) {
			slog.Warn("bootstrap admin skipped: only 2 admins are allowed", "email", email)
			continue
		}
		if err != nil {
			slog.Error("bootstrap admins", "err", err)
			return
		}
		if tag.RowsAffected() > 0 {
			slog.Info("bootstrap admin promoted", "email", email)
		}
	}
}

// PromoteSuperAdmin makes the SUPER_ADMIN_EMAIL account the Super Admin, called
// at startup. If another account held the role, it goes back to an ordinary
// user (the new Super Admin can make it an admin again). Unset: no change.
func (s *Server) PromoteSuperAdmin(ctx context.Context) {
	email := s.cfg.SuperAdminEmail
	if email == "" {
		return
	}
	tx, err := s.db.Begin(ctx)
	if err != nil {
		slog.Error("super admin", "err", err)
		return
	}
	defer tx.Rollback(ctx)
	var id, role string
	err = tx.QueryRow(ctx, `SELECT id::text, role FROM users WHERE email = $1 FOR UPDATE`, email).Scan(&id, &role)
	if errors.Is(err, pgx.ErrNoRows) {
		slog.Warn("SUPER_ADMIN_EMAIL: no account with that email yet", "email", email)
		return
	}
	if err != nil {
		slog.Error("super admin", "err", err)
		return
	}
	if role == roleSuperAdmin {
		return
	}
	var previous []string
	rows, err := tx.Query(ctx, `UPDATE users SET role = 'user', updated_at = now()
		WHERE role = 'super_admin' AND id <> $1 RETURNING id::text`, id)
	if err == nil {
		for rows.Next() {
			var p string
			if rows.Scan(&p) == nil {
				previous = append(previous, p)
			}
		}
		rows.Close()
		err = rows.Err()
	}
	if err == nil {
		_, err = tx.Exec(ctx, `UPDATE users SET role = 'super_admin', updated_at = now() WHERE id = $1`, id)
	}
	if err == nil { // sign in again, with the emailed code
		_, err = tx.Exec(ctx, `UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`, id)
	}
	if err == nil {
		err = tx.Commit(ctx)
	}
	if err != nil {
		slog.Error("super admin", "err", err)
		return
	}
	slog.Info("Super Admin set from SUPER_ADMIN_EMAIL", "email", email)
	s.audit(ctx, "", "system.super_admin_set", id, map[string]any{"from_role": role, "previous_super_admins": previous}, "")
}

// RunMaintenance periodically purges expired refresh tokens so the table stays
// small as the user base grows. Revoked-but-unexpired tokens are kept because
// refresh-token reuse detection needs them.
func (s *Server) RunMaintenance(ctx context.Context) {
	t := time.NewTicker(time.Hour)
	defer t.Stop()
	for {
		if n, err := s.RunEarningsBonus(ctx); err != nil && ctx.Err() == nil {
			slog.Error("maintenance: earnings bonus", "err", err)
		} else if n > 0 {
			slog.Info("maintenance: earnings bonus days processed", "days", n)
		}
		if n, err := s.RunStakeRewards(ctx); err != nil && ctx.Err() == nil {
			slog.Error("maintenance: stake rewards", "err", err)
		} else if n > 0 {
			slog.Info("maintenance: monthly stake rewards paid", "months", n)
		}
		tag, err := s.db.Exec(ctx, `DELETE FROM refresh_tokens WHERE expires_at < now() - interval '1 day'`)
		if err != nil && ctx.Err() == nil {
			slog.Error("maintenance: purge refresh tokens", "err", err)
		} else if n := tag.RowsAffected(); n > 0 {
			slog.Info("maintenance: purged expired refresh tokens", "count", n)
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

func (s *Server) Routes() http.Handler {
	mux := http.NewServeMux()

	authed := func(h http.HandlerFunc) http.Handler { return s.requireAuth(h) }
	admin := func(h http.HandlerFunc) http.Handler { return s.requireAuth(s.requireAdmin(h)) }
	superAdmin := func(h http.HandlerFunc) http.Handler { return s.requireAuth(s.requireSuperAdmin(h)) }
	limited := func(h http.HandlerFunc) http.Handler { return s.authLimiter.Middleware(h) }

	mux.HandleFunc("GET /api/health", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{
			"ok": true, "google_oauth": s.google != nil,
			"coin_name": coinName, "coin_symbol": coinSymbol,
		})
	})

	// Auth
	mux.HandleFunc("GET /api/public/overview", s.handlePublicOverview) // welcome page: plans + live price, no member data
	mux.Handle("POST /api/auth/register", limited(s.handleRegisterClosed))
	mux.Handle("POST /api/auth/login", limited(s.handleLogin))
	mux.Handle("POST /api/auth/password/forgot", limited(s.handleForgotPassword)) // emails a 6-digit code
	mux.Handle("POST /api/auth/password/reset", limited(s.handleResetPassword))
	mux.Handle("POST /api/auth/activate/check", limited(s.handleCheckActivation))     // is the link usable? changes nothing
	mux.Handle("POST /api/auth/activate", limited(s.handleActivate))                  // the link in the activation email
	mux.Handle("POST /api/auth/activation/resend", limited(s.handleResendActivation)) // emails a new activation link
	mux.HandleFunc("POST /api/auth/refresh", s.handleRefresh)                         // 256-bit random token; global limiter suffices
	mux.HandleFunc("POST /api/auth/logout", s.handleLogout)
	mux.Handle("GET /api/auth/oauth/google/start", limited(s.handleGoogleStart))
	mux.Handle("GET /api/auth/oauth/google/callback", limited(s.handleGoogleCallback))

	// Profile / wallet
	mux.Handle("GET /api/me", authed(s.handleGetMe))
	mux.Handle("PATCH /api/me", authed(s.handleUpdateMe))
	mux.Handle("POST /api/me/password", authed(s.handleChangePassword))
	mux.Handle("POST /api/me/username", limited(authed(s.handleSetUsername).ServeHTTP))
	mux.Handle("GET /api/me/binary", authed(s.handleMyBinary))
	// Only the (at most 2) admins create accounts, on their own Left or Right.
	mux.Handle("GET /api/me/placement", authed(s.handlePlacementPreview))
	mux.Handle("POST /api/me/downline", authed(s.handleAddDownline))
	// Add user is open to every member; the two lookups keep their old paths for installed apps.
	mux.Handle("GET /api/admin/usernames/suggest", authed(s.handleSuggestUsernames)) // Add user: is the name free + alternatives
	mux.Handle("GET /api/admin/sponsors/lookup", authed(s.handleLookupSponsor))      // Add user: Sponsor ID -> member's name
	mux.Handle("GET /api/me/wallets", authed(s.handleMyWallets))
	mux.Handle("GET /api/me/bonus", authed(s.handleMyBonus))
	mux.Handle("GET /api/me/ledger", authed(s.handleMyLedger))
	mux.Handle("GET /api/me/summary", authed(s.handleMySummary))                          // View Summary: full history with From / To
	mux.Handle("GET /api/me/coin-switch", authed(s.handleMyCoinSwitch))                   // what the switch from BDX to SOL did to my coins
	mux.Handle("GET /api/assistant", authed(s.handleAssistantStatus))                     // help chat: is it switched on?
	mux.Handle("POST /api/assistant", authed(s.handleAssistant))                          // help chat: answer a question
	mux.Handle("GET /api/transfers", authed(s.handleMyTransfers))                         // Coin Transfer: history + settings
	mux.Handle("GET /api/transfers/recipients", authed(s.handleTransferRecipients))       // auto-suggest members by name
	mux.Handle("POST /api/transfers/otp", limited(authed(s.handleTransferOTP).ServeHTTP)) // emails a code for this transfer
	mux.Handle("POST /api/transfers", limited(authed(s.handleCreateTransfer).ServeHTTP))
	mux.Handle("POST /api/me/convert-returns", authed(s.handleConvertReturns))          // own Monthly Returns -> Exchange Balance
	mux.Handle("POST /api/me/convert-to-earning", superAdmin(s.handleConvertToEarning)) // own Exchange -> Earning Balance
	mux.Handle("POST /api/me/txn-password", limited(authed(s.handleSetTxnPassword).ServeHTTP))
	mux.Handle("POST /api/me/txn-password/otp", limited(authed(s.handleTxnPasswordOTP).ServeHTTP))

	// Staking
	mux.Handle("GET /api/plans", authed(s.handleListPlans))
	mux.Handle("GET /api/rates/bdx-usdt", authed(s.handleBDXPrice))   // live KuCoin price used for packages
	mux.Handle("GET /api/me/team-bonus", authed(s.handleMyTeamBonus)) // referral and matching bonus history
	mux.Handle("GET /api/me/business", authed(s.handleMyBusiness))    // this month's Left / Right business by day
	mux.Handle("GET /api/stakes", authed(s.handleMyStakes))
	mux.Handle("POST /api/stakes", authed(s.handleCreateStake))
	mux.Handle("POST /api/stakes/{id}/redeem", authed(s.handleRedeemStake))
	mux.Handle("GET /api/stakes/{id}/emergency-withdrawal", authed(s.handleEmergencyQuote))
	mux.Handle("POST /api/stakes/{id}/emergency-withdrawal", authed(s.handleEmergencyWithdraw))
	mux.Handle("POST /api/stakes/{id}/emergency-withdrawal/cancel", authed(s.handleCancelEmergency))
	mux.Handle("GET /api/me/withdrawals", authed(s.handleMyWithdrawals))
	mux.Handle("GET /api/me/wallet-withdrawals", authed(s.handleMyWalletWithdrawals)) // Exchange Balance -> own wallet
	mux.Handle("POST /api/me/wallet-withdrawals", authed(s.handleCreateWalletWithdrawal))
	mux.Handle("POST /api/me/wallet-withdrawals/otp", authed(s.handleWalletWithdrawalOTP))
	mux.Handle("GET /api/me/wallet-withdrawals/updates", authed(s.handleWalletWithdrawalUpdates))
	mux.Handle("POST /api/me/wallet-withdrawals/{id}/cancel", authed(s.handleCancelWalletWithdrawal))
	mux.Handle("POST /api/me/wallet-withdrawals/{id}/seen", authed(s.handleWalletWithdrawalSeen))
	// Deposits: a user requests BDX from their supervisor (placed-under parent),
	// who provides it from their own balance; admins can also approve any request.
	mux.Handle("GET /api/deposits/info", authed(s.handleDepositInfo))
	mux.Handle("GET /api/me/deposit-address", authed(s.handleMyDepositAddress)) // own on-chain address
	mux.Handle("GET /api/me/chain-deposits", authed(s.handleMyChainDeposits))
	mux.Handle("GET /api/deposits", authed(s.handleMyDeposits))
	mux.Handle("POST /api/deposits", authed(s.handleCreateDeposit))
	mux.Handle("POST /api/deposits/exchange", authed(s.handleCreateExchangeDeposit)) // Tx ID + screenshot
	mux.Handle("GET /api/deposits/{id}/proof", authed(s.handleMyDepositProof))
	mux.Handle("GET /api/team/deposits", authed(s.handleTeamDeposits))
	mux.Handle("POST /api/team/deposits/{id}/approve", authed(s.handleTeamApproveDeposit))
	mux.Handle("POST /api/team/deposits/{id}/reject", authed(s.handleTeamRejectDeposit))

	// Admin
	mux.Handle("GET /api/admin/stats", admin(s.handleAdminStats))
	mux.Handle("GET /api/admin/users", admin(s.handleAdminListUsers))
	mux.Handle("GET /api/admin/users/{id}", admin(s.handleAdminGetUser))
	mux.Handle("GET /api/admin/users/{id}/bonus", admin(s.handleAdminUserBonus))
	// Earnings-backed bonus (paid only from recorded earnings).
	mux.Handle("GET /api/admin/bonus", admin(s.handleAdminBonus))
	mux.Handle("POST /api/admin/bonus/earnings", admin(s.handleAdminAddEarnings))
	mux.Handle("PUT /api/admin/bonus/settings", admin(s.handleAdminBonusSettings))
	mux.Handle("POST /api/admin/bonus/run", admin(s.handleAdminRunBonus))
	mux.Handle("PATCH /api/admin/users/{id}", admin(s.handleAdminUpdateUser))
	mux.Handle("POST /api/admin/users/{id}/balance", admin(s.handleAdminAdjustBalance))
	mux.Handle("POST /api/admin/users/{id}/activation", admin(s.handleAdminResendActivation)) // email a new activation link
	mux.Handle("GET /api/admin/plans", admin(s.handleAdminListPlans))
	mux.Handle("POST /api/admin/plans", superAdmin(s.handleAdminCreatePlan)) // admins can view plans; only the Super Admin changes them
	mux.Handle("PUT /api/admin/plans/{id}", superAdmin(s.handleAdminUpdatePlan))
	mux.Handle("GET /api/admin/stakes", admin(s.handleAdminListStakes))
	mux.Handle("GET /api/admin/wallet-withdrawals", admin(s.handleAdminWalletWithdrawals))
	mux.Handle("POST /api/admin/wallet-withdrawals/{id}/processing", admin(s.handleAdminWalletProcessing))
	mux.Handle("POST /api/admin/wallet-withdrawals/{id}/approve", admin(s.handleAdminWalletApprove))
	mux.Handle("POST /api/admin/wallet-withdrawals/{id}/fail", admin(s.handleAdminWalletFail))
	mux.Handle("GET /api/admin/withdrawals", admin(s.handleAdminWithdrawals))
	mux.Handle("GET /api/admin/reports", admin(s.handleAdminReport)) // per day, month or year and balance
	mux.Handle("GET /api/admin/reports/entries", admin(s.handleAdminReportEntries))
	mux.Handle("GET /api/admin/transactions", admin(s.handleAdminTransactions)) // every deposit and withdrawal
	mux.Handle("POST /api/admin/withdrawals/{id}/approve", admin(s.handleAdminWithdrawalApprove))
	mux.Handle("POST /api/admin/withdrawals/{id}/paid", admin(s.handleAdminWithdrawalPaid))
	mux.Handle("POST /api/admin/withdrawals/{id}/reject", admin(s.handleAdminWithdrawalReject))
	// Operations dashboard: stake requests waiting for approval.
	mux.Handle("GET /api/admin/approvals", admin(s.handleAdminApprovals)) // live badge: what waits for approval
	mux.Handle("GET /api/admin/operations/summary", admin(s.handleAdminOpsSummary))
	mux.Handle("GET /api/admin/stake-requests", admin(s.handleAdminListStakeRequests))
	mux.Handle("POST /api/admin/stake-requests/{id}/approve", admin(s.handleAdminApproveStake))
	mux.Handle("POST /api/admin/stake-requests/{id}/reject", admin(s.handleAdminRejectStake))
	mux.Handle("GET /api/admin/users/{id}/team-bonus", admin(s.handleAdminUserTeamBonus))
	mux.Handle("GET /api/admin/deposits", admin(s.handleAdminListDeposits))
	mux.Handle("GET /api/admin/chain-deposits", admin(s.handleAdminChainDeposits))
	mux.Handle("GET /api/admin/deposits/{id}/proof", admin(s.handleAdminDepositProof))
	mux.Handle("POST /api/admin/deposits/{id}/approve", admin(s.handleAdminApproveDeposit))
	mux.Handle("POST /api/admin/deposits/{id}/reject", admin(s.handleAdminRejectDeposit))
	mux.Handle("GET /api/admin/deposits/settings", admin(s.handleAdminGetDepositSettings))
	mux.Handle("GET /api/admin/deposits/by-user", admin(s.handleAdminDepositsByUser))
	mux.Handle("PUT /api/admin/deposits/settings", superAdmin(s.handleAdminUpdateDepositSettings)) // the central address
	mux.Handle("GET /api/admin/audit-logs", admin(s.handleAdminAuditLogs))
	// Internal chat: direct messages, reports, and the announcements channel.
	mux.Handle("GET /api/trades", authed(s.handleTrades)) // Buy & Sell inside Chat
	mux.Handle("POST /api/trades", authed(s.handleCreateTrade))
	mux.Handle("POST /api/trades/{id}/accept", authed(s.handleAcceptTrade))
	mux.Handle("POST /api/trades/{id}/ignore", authed(s.handleIgnoreTrade))
	mux.Handle("POST /api/trades/{id}/close", authed(s.handleCloseTrade))
	mux.Handle("GET /api/chat/summary", authed(s.handleChatSummary))
	mux.Handle("GET /api/chat/conversations", authed(s.handleChatConversations))
	mux.Handle("GET /api/chat/users/{username}/messages", authed(s.handleChatMessages))
	mux.Handle("POST /api/chat/users/{username}/messages", authed(s.handleChatSend))
	mux.Handle("POST /api/chat/users/{username}/report", authed(s.handleChatReport))
	mux.Handle("GET /api/chat/messages/{id}/image", authed(s.handleChatImage))
	mux.Handle("GET /api/chat/announcements", authed(s.handleAnnouncements))
	mux.Handle("GET /api/chat/announcements/{id}/image", authed(s.handleAnnouncementImage))
	mux.Handle("POST /api/admin/announcements", superAdmin(s.handlePostAnnouncement))
	mux.Handle("DELETE /api/admin/announcements/{id}", superAdmin(s.handleDeleteAnnouncement))
	mux.Handle("GET /api/admin/chat/reports", admin(s.handleAdminChatReports))
	mux.Handle("GET /api/admin/chat/reports/{id}/messages", admin(s.handleAdminChatReportMessages))
	mux.Handle("GET /api/admin/chat/reports/{id}/images/{message}", admin(s.handleAdminChatReportImage))
	mux.Handle("POST /api/admin/chat/reports/{id}/close", admin(s.handleAdminChatReportClose))

	var h http.Handler = mux
	h = s.apiLimiter.Middleware(h)
	h = s.cors(h)
	h = securityHeaders(s.cfg.CookieSecure, h)
	h = recoverer(h)
	h = requestLogger(h)
	return h
}
