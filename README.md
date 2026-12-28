# Make A Deal

Crypto staking platform: Go API, React (Vite) frontend, PostgreSQL, Google OAuth.

```
backend/                Go 1.22+ API (net/http, pgx, argon2id, JWT)
  cmd/server/main.go    entrypoint (+ --promote-admin flag)
  internal/api/         routes, middleware, handlers (auth, user, staking, admin)
  internal/security/    argon2id, JWT, AES-GCM, tokens
  internal/db/          pool + embedded schema.sql (auto-migrates on start)
frontend/               React 18 + react-router; Vite proxies /api -> :8080
```

## Quick start

Prerequisites: **Go 1.22+**, **Node 20+**, **Docker** (or a local PostgreSQL 13+).

```bash
# 1. Database
docker compose up -d

# 2. Backend
cd backend
cp .env.example .env
#   set JWT_SECRET      (openssl rand -base64 48)
#   set ENCRYPTION_KEY  (openssl rand -hex 32)
go mod tidy
go run ./cmd/server

# 3. Sample staking plans (optional)
docker compose exec -T postgres psql -U xcrypto -d xcrypto < backend/seed.sql

# 4. Frontend
cd frontend
npm install
npm run dev            # http://localhost:5173
```

5. Register at http://localhost:5173, then make yourself an admin:
   ```bash
   cd backend && go run ./cmd/server --promote-admin you@example.com
   ```
   Log out and in again. The **Admin** tab appears.
6. In **Admin → Users → Details**, credit your account with some USDT, then stake it from **Staking**.

## Features

| Area | What's there |
|---|---|
| Registration / Login | Email + password (argon2id), lockout for 15 min after 5 failed attempts, constant-time responses for unknown users |
| OAuth | Google OIDC, Authorization Code + **PKCE** + state, verified-email linking with pre-account-hijack protection |
| Sessions | 15-min JWT access token held **in memory only**, 7-day refresh token in an `HttpOnly; SameSite=Strict` cookie scoped to `/api/auth`, **rotated on every use with reuse detection** (a replayed token revokes the whole session family) |
| Profile | Edit name/phone, change or set password (signs out other devices), wallet balances, transaction history |
| BELDEX staking | Single coin **BELDEX (BDX)**. Plans have a fixed stake amount, a rate (% per month or per year) and a tenure in months. Start and end dates are **fixed when the user stakes**. Rewards accumulate once per completed month and are shown live. Withdrawal: none in the first 3 months; from 3 to 12 months a principal withdrawal with all rewards earned deducted (admin approval); full principal from 12 months. Stakes from before migration 038 keep their old terms (1% deducted after 90 days, full principal at the plan's end). Money math uses Postgres `NUMERIC(36,8)` (BigInt in the UI), never floats |
| Deposits | User sends BDX to the Make A Deal wallet address (set by an admin), then submits the amount and transaction ID. Nothing is credited until an admin approves it in **Admin → Operations** (the received amount can be corrected); rejections carry a reason. Each transaction ID can be claimed once. Closed until an admin sets the address and opens deposits |
| Admin | Stats, user search, block/unblock (revokes sessions instantly), promote/demote, credit/debit balance (reason required), plan CRUD, all stakes, audit log |
| Hardening | Per-IP rate limiting (stricter on auth), role and status re-checked in the DB on every request, Origin-checked cookie endpoints (CSRF), strict JSON decoding with size limits, security headers / HSTS, request timeouts, audit trail for sensitive actions, production config guard rails |

## Staking plans (seeded by `backend/seed.sql`)

| Plan | Stake | Rate | Tenure | Accumulates per month | Total reward | Withdrawal at maturity |
|---|---|---|---|---|---|---|
| Plan 1 | 1,000 BDX | 2% / month | 24 months | 20 BDX | 480 BDX | 1,480 BDX |
| Plan 2 | 2,000 BDX | 2% / month | 24 months | 40 BDX | 960 BDX | 2,960 BDX |
| Plan 3 | 5,000 BDX | 2% / month | 24 months | 100 BDX | 2,400 BDX | 7,400 BDX |
| Plan 4 | 10,000 BDX | 2% / month | 24 months | 200 BDX | 4,800 BDX | 14,800 BDX |

Admins can add or edit plans in **Admin → Plans**. Edits apply only to new stakes.

## Load testing

`backend/cmd/loadtest` seeds N users with stakes, then drives mixed traffic and reports p50/p95/p99 latency:
```bash
go run ./cmd/loadtest -mode seed -users 10000
# start the API with AUTH_RATE_LIMIT_PER_MIN=100000 API_RATE_LIMIT_PER_MIN=10000000 (all traffic is from one IP)
go run ./cmd/loadtest -mode run -logins 1000 -concurrency 300 -duration 60s
go run ./cmd/loadtest -mode cleanup
```

## Google OAuth

In Google Cloud Console, create an OAuth client of type *Web application* and add the authorised redirect URI
`http://localhost:5173/api/auth/oauth/google/callback`. In production, use your HTTPS domain. Put the ID and secret in `.env`.

## Live deployment

| Part | URL / location |
|---|---|
| Website (Vercel project `x-crypto`) | https://makeadeal.global (also https://x-crypto-five.vercel.app) |
| API (Railway project `x-crypto`, service `api`) | https://api-production-fa72e869.up.railway.app (reached via the site's `/api`) |
| Database | Railway `Postgres` service (private network only) |

Redeploy after changes: `cd backend && railway up --service api` and `cd frontend && npx vercel@48 deploy --prod`.

## Deploying: Vercel (frontend) + Railway (backend + Postgres)

```
browser ──> https://<app>.vercel.app ──┬── static React build
                                       └── /api/*  ──rewrite──> https://<api>.up.railway.app ──> Postgres (Railway)
```
Vercel proxies `/api/*` to Railway, so the browser sees one site. The refresh cookie stays
first-party (`SameSite=Strict`), and no CORS setup is needed.

**1. Railway: backend + database**
```bash
npm i -g @railway/cli
railway login
cd backend
railway init                 # create project "x-crypto"
railway add --database postgres
railway up                   # builds backend/Dockerfile (first run may fail until variables are set)
```
In the Railway dashboard, open the backend service:
- **Variables:**

  | Variable | Value |
  |---|---|
  | `DATABASE_URL` | `${{Postgres.DATABASE_URL}}` |
  | `APP_ENV` | `staging` or `production` |
  | `COOKIE_SECURE` | `true` |
  | `TRUST_PROXY_HOPS` | `2` |
  | `FRONTEND_URL` | `https://<your-app>.vercel.app` (set after step 2), or your own domain |
  | `FRONTEND_ALT_URLS` | Optional: other addresses of the site, comma-separated |
  | `JWT_SECRET` | new random value, **not** your local one |
  | `ENCRYPTION_KEY` | new 64-hex value; back it up, because losing it makes government ID data unreadable |
  | `ADMIN_EMAILS` | your email |
  | `SUPER_ADMIN_EMAIL` | the one account that is Super Admin (grants/revokes admin, manages admins, deposit settings); change it to hand the role over |
  | `SMTP_HOST` | optional: your email provider's SMTP server, e.g. `smtp.gmail.com`. Leave unset and "Forgot password" says email isn't available yet |
  | `SMTP_PORT` | `587` (STARTTLS, default) or `465` (TLS) |
  | `SMTP_USERNAME` / `SMTP_PASSWORD` | the SMTP login (for Gmail, an app password, not the account password) |
  | `MAIL_FROM` | the sender address, e.g. `no-reply@yourdomain.com`; required when `SMTP_HOST` is set |
  | `MAIL_FROM_NAME` | optional, defaults to `Make A Deal` |

- **Settings → Networking → Generate Domain**, then check that `https://<api>.up.railway.app/api/health` returns `ok`.

Generate secrets in PowerShell:
```powershell
$r=[Security.Cryptography.RandomNumberGenerator]::Create(); $a=New-Object byte[] 48; $r.GetBytes($a); "JWT_SECRET=" + [Convert]::ToBase64String($a)
$b=New-Object byte[] 32; $r.GetBytes($b); "ENCRYPTION_KEY=" + (-join ($b | % { $_.ToString('x2') }))
```

**2. Vercel: frontend**
1. In `frontend/vercel.json`, replace `REPLACE-WITH-RAILWAY-DOMAIN.up.railway.app` with your Railway domain.
2. Deploy:
   ```bash
   npm i -g vercel
   cd frontend
   vercel login
   vercel --prod
   ```
3. Put the resulting `https://<your-app>.vercel.app` into Railway's `FRONTEND_URL`. Railway redeploys automatically.
4. Register on the Vercel URL with the email from `ADMIN_EMAILS`. You are admin immediately.

**Google sign-in (optional):** add `https://<your-app>.vercel.app/api/auth/oauth/google/callback` as an authorised redirect URI in Google Cloud. Then set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and `GOOGLE_REDIRECT_URL` (that same URL) on Railway.

## Production checklist

- `APP_ENV=production`, `COOKIE_SECURE=true`, an HTTPS `FRONTEND_URL` (the config refuses to start otherwise).
- Serve `frontend/dist` and the API under **one domain** (for example nginx: `/` → static files, `/api` → Go), so cookies stay first-party.
  Add a strict CSP for the frontend there. Set `TRUST_PROXY=true` only behind that proxy.
- Keep `JWT_SECRET` and `ENCRYPTION_KEY` in a secrets manager. Rotating `ENCRYPTION_KEY` requires re-encrypting government IDs.
- Use `sslmode=require` on `DATABASE_URL`, back up regularly, and run a dedicated DB user.
- The per-IP rate limiter is in-memory. With multiple instances, move it to Redis or the load balancer.

## Not included yet (recommended next steps)

- **Email verification and password reset.** These need an email provider such as SES, SendGrid or Postmark.
- **TOTP 2FA**, at least for admins and withdrawals.
- **KYC** with a verification provider (Aadhaar/PAN checks).
- **Real deposits and withdrawals.** Today balances only change through admin credit/debit and staking. Real flows would use a crypto custody/wallet provider.
- **A funding source for staking rewards.** Currently rewards are simply credited. Back them with a treasury account in the ledger.

> **Compliance note:** in India, crypto platforms must register with FIU-IND (PMLA) and follow KYC/AML rules. Fixed-yield "staking" products can also fall under deposit or collective-investment rules. Get legal advice before launch.
