// Package config loads and validates runtime configuration from the environment.
package config

import (
	"bufio"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"strconv"
	"strings"
	"time"
)

type Config struct {
	Env             string
	Port            string
	DatabaseURL     string
	FrontendURL     string
	FrontendAltURLs []string // other addresses of the same site, e.g. the old one
	JWTSecret       []byte
	EncryptionKey   []byte
	AccessTokenTTL  time.Duration
	RefreshTokenTTL time.Duration
	CookieSecure    bool
	// ProxyHops = number of trusted reverse proxies in front of the app.
	// 0: use the TCP peer address. 1: our own proxy (e.g. Railway edge).
	// 2: Vercel rewrite -> Railway edge -> app.
	ProxyHops int
	// MatchingPayout is when the daily matching bonus is paid, as an offset from
	// midnight India time (MATCHING_PAYOUT_TIME, "21:30" by default).
	MatchingPayout time.Duration
	AdminEmails    []string // promoted to admin automatically (bootstrap)
	// SuperAdminEmail is the one account made Super Admin at startup. The role
	// can only be handed over by changing this setting, never from the app.
	SuperAdminEmail string
	DBMaxConns      int32
	AuthRatePerMin  float64 // per-IP limit on login/register/OAuth
	APIRatePerMin   float64 // per-IP limit on all requests

	GoogleClientID     string
	GoogleClientSecret string
	GoogleRedirectURL  string

	// On-chain deposits (Step 6). Empty BDXGateURL = automatic deposits off.
	BDXGateURL          string // bdxgate in front of the view-only wallet, e.g. http://beldex.railway.internal:8080
	BDXGateToken        string
	BDXMinConfirmations int // blocks before a transfer is credited (default 60)
	BDXAtomicDecimals   int // atomic units per BDX = 10^n (Beldex: 9)

	// Admins confirm each sign-in with an emailed code (needs email). Set
	// ADMIN_LOGIN_CODE=false only to get back in when email stops working.
	AdminLoginCode bool
	// Outgoing email (forgot-password codes). Empty SMTPHost = email off.
	SMTPHost     string
	SMTPPort     string
	SMTPUsername string
	SMTPPassword string
	MailFrom     string // sender address, e.g. no-reply@example.com
	MailFromName string

	// Help assistant (Claude). Empty AnthropicAPIKey = the assistant is off.
	AnthropicAPIKey  string
	AnthropicBaseURL string // optional override (tests); default is the Claude API
	AssistantModel   string
}

func (c *Config) IsProduction() bool { return c.Env == "production" }

func Load() (*Config, error) {
	loadDotEnv(".env")

	c := &Config{
		Env:                get("APP_ENV", "development"),
		Port:               get("PORT", "8080"),
		DatabaseURL:        get("DATABASE_URL", "postgres://xcrypto:xcrypto@localhost:5432/xcrypto?sslmode=disable"),
		FrontendURL:        strings.TrimRight(get("FRONTEND_URL", "http://localhost:5173"), "/"),
		CookieSecure:       getBool("COOKIE_SECURE", false),
		GoogleClientID:     get("GOOGLE_CLIENT_ID", ""),
		GoogleClientSecret: get("GOOGLE_CLIENT_SECRET", ""),
		GoogleRedirectURL:  get("GOOGLE_REDIRECT_URL", "http://localhost:5173/api/auth/oauth/google/callback"),
	}

	var err error
	if c.AccessTokenTTL, err = time.ParseDuration(get("ACCESS_TOKEN_TTL", "15m")); err != nil {
		return nil, fmt.Errorf("ACCESS_TOKEN_TTL: %w", err)
	}
	if c.RefreshTokenTTL, err = time.ParseDuration(get("REFRESH_TOKEN_TTL", "168h")); err != nil {
		return nil, fmt.Errorf("REFRESH_TOKEN_TTL: %w", err)
	}

	defaultHops := "0"
	if getBool("TRUST_PROXY", false) { // legacy flag
		defaultHops = "1"
	}
	if c.ProxyHops, err = strconv.Atoi(get("TRUST_PROXY_HOPS", defaultHops)); err != nil || c.ProxyHops < 0 || c.ProxyHops > 5 {
		return nil, errors.New("TRUST_PROXY_HOPS must be between 0 and 5")
	}
	for _, e := range strings.Split(get("ADMIN_EMAILS", ""), ",") {
		if e = strings.ToLower(strings.TrimSpace(e)); e != "" {
			c.AdminEmails = append(c.AdminEmails, e)
		}
	}

	c.SuperAdminEmail = strings.ToLower(strings.TrimSpace(get("SUPER_ADMIN_EMAIL", "")))

	payout, err := time.Parse("15:04", strings.TrimSpace(get("MATCHING_PAYOUT_TIME", "21:30")))
	if err != nil {
		return nil, fmt.Errorf("MATCHING_PAYOUT_TIME must be a 24-hour time like 21:30")
	}
	c.MatchingPayout = time.Duration(payout.Hour())*time.Hour + time.Duration(payout.Minute())*time.Minute
	maxConns, err := strconv.Atoi(get("DB_MAX_CONNS", "25"))
	if err != nil || maxConns < 2 || maxConns > 500 {
		return nil, errors.New("DB_MAX_CONNS must be between 2 and 500")
	}
	c.DBMaxConns = int32(maxConns)
	if c.AuthRatePerMin, err = strconv.ParseFloat(get("AUTH_RATE_LIMIT_PER_MIN", "10"), 64); err != nil || c.AuthRatePerMin <= 0 {
		return nil, errors.New("AUTH_RATE_LIMIT_PER_MIN must be a positive number")
	}
	if c.APIRatePerMin, err = strconv.ParseFloat(get("API_RATE_LIMIT_PER_MIN", "300"), 64); err != nil || c.APIRatePerMin <= 0 {
		return nil, errors.New("API_RATE_LIMIT_PER_MIN must be a positive number")
	}

	c.BDXGateURL = strings.TrimRight(get("BDX_GATE_URL", ""), "/")
	c.BDXGateToken = get("BDX_GATE_TOKEN", "")
	if c.BDXGateURL != "" && len(c.BDXGateToken) < 32 {
		return nil, errors.New("BDX_GATE_TOKEN must be at least 32 characters when BDX_GATE_URL is set")
	}
	if c.BDXMinConfirmations, err = strconv.Atoi(get("BDX_MIN_CONFIRMATIONS", "60")); err != nil || c.BDXMinConfirmations < 10 || c.BDXMinConfirmations > 1000 {
		return nil, errors.New("BDX_MIN_CONFIRMATIONS must be between 10 and 1000")
	}
	if c.BDXAtomicDecimals, err = strconv.Atoi(get("BDX_ATOMIC_DECIMALS", "9")); err != nil || c.BDXAtomicDecimals < 0 || c.BDXAtomicDecimals > 18 {
		return nil, errors.New("BDX_ATOMIC_DECIMALS must be between 0 and 18")
	}

	c.AdminLoginCode = getBool("ADMIN_LOGIN_CODE", true)
	c.SMTPHost = strings.TrimSpace(get("SMTP_HOST", ""))
	c.SMTPPort = strings.TrimSpace(get("SMTP_PORT", "587"))
	c.SMTPUsername = strings.TrimSpace(get("SMTP_USERNAME", ""))
	c.SMTPPassword = get("SMTP_PASSWORD", "")
	// Google shows app passwords as "abcd efgh ijkl mnop"; the spaces are not part of it.
	if strings.EqualFold(c.SMTPHost, "smtp.gmail.com") {
		c.SMTPPassword = strings.ReplaceAll(c.SMTPPassword, " ", "")
	}
	c.MailFrom = strings.TrimSpace(get("MAIL_FROM", ""))
	c.MailFromName = strings.TrimSpace(get("MAIL_FROM_NAME", "Make A Deal"))
	c.AnthropicAPIKey = strings.TrimSpace(get("ANTHROPIC_API_KEY", ""))
	c.AnthropicBaseURL = strings.TrimRight(strings.TrimSpace(get("ANTHROPIC_BASE_URL", "")), "/")
	c.AssistantModel = strings.TrimSpace(get("ASSISTANT_MODEL", "claude-opus-5-5"))
	if c.SMTPHost != "" {
		if !strings.Contains(c.MailFrom, "@") {
			return nil, errors.New("MAIL_FROM must be set to the sender address when SMTP_HOST is set")
		}
		if p, err := strconv.Atoi(c.SMTPPort); err != nil || p < 1 || p > 65535 {
			return nil, errors.New("SMTP_PORT must be a port number (usually 587 or 465)")
		}
	}

	secret := os.Getenv("JWT_SECRET")
	if len(secret) < 32 {
		return nil, errors.New("JWT_SECRET must be set and at least 32 characters long")
	}
	c.JWTSecret = []byte(secret)

	for _, u := range strings.Split(get("FRONTEND_ALT_URLS", ""), ",") {
		if u = strings.TrimRight(strings.TrimSpace(u), "/"); u != "" {
			c.FrontendAltURLs = append(c.FrontendAltURLs, u)
		}
	}

	key, err := hex.DecodeString(os.Getenv("ENCRYPTION_KEY"))
	if err != nil || len(key) != 32 {
		return nil, errors.New("ENCRYPTION_KEY must be 64 hex characters (32 bytes); generate with: openssl rand -hex 32")
	}
	c.EncryptionKey = key

	if c.IsProduction() {
		if !c.CookieSecure {
			return nil, errors.New("COOKIE_SECURE must be true in production")
		}
		if !strings.HasPrefix(c.FrontendURL, "https://") {
			return nil, errors.New("FRONTEND_URL must use https in production")
		}
		for _, u := range c.FrontendAltURLs {
			if !strings.HasPrefix(u, "https://") {
				return nil, errors.New("FRONTEND_ALT_URLS must use https in production")
			}
		}
	}
	return c, nil
}

func get(k, def string) string {
	if v, ok := os.LookupEnv(k); ok && v != "" {
		return v
	}
	return def
}

func getBool(k string, def bool) bool {
	switch strings.ToLower(get(k, "")) {
	case "":
		return def
	case "1", "true", "yes":
		return true
	default:
		return false
	}
}

// loadDotEnv reads KEY=VALUE pairs from a file without overriding real env vars.
func loadDotEnv(path string) {
	f, err := os.Open(path)
	if err != nil {
		return
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		k, v, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		k = strings.TrimSpace(k)
		v = strings.Trim(strings.TrimSpace(v), `"'`)
		if _, exists := os.LookupEnv(k); !exists {
			_ = os.Setenv(k, v)
		}
	}
}
