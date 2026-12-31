# QA regression suite

End-to-end checks for every feature in the requirements (deposits, chat, staking,
round figures, theme, profile, forgot password, Nexus links, Sponsor ID, View
Summary, matching bonus, landing page, Admin / Super Admin access). Run them
before every release.

Everything runs against your **local** database (Docker) and a local API on port
8092. Test users are `loadtest-N@example.com`; they are deleted and re-created for
each suite and removed at the end. Nothing touches production except `live.py`,
which only reads.

## Needs

- Docker with the local Postgres running (`docker compose up -d postgres`)
- Go, Python 3, Node.js
- Google Chrome (for the browser checks; set `CHROME_PATH` if it isn't in the default Windows location)
- Once: `cd qa && npm install`

## Run

From the repo root:

```sh
python qa/run_api.py            # all API suites (about 2 minutes)
python qa/run_api.py sponsor    # one or more suites by name
python qa/run_ui.py             # browser checks: features + every page, 1440/390 px, light/dark (about 6 minutes)
python qa/live.py               # read-only checks of the live site and API
cd backend && go test ./...     # Go unit tests
```

Each prints `PASS` / `FAIL` lines and a total. Logs go to `qa/logs/`, browser
screenshots to `qa/shots/` (both git-ignored).

## Suites (`qa/suites/`)

| Suite | Covers |
|---|---|
| deposits | Tx ID + screenshot deposits, admin approve (adjusted amount) / reject, duplicates, proof access |
| chat | direct messages, images, unread, paging, rate limit, reports, Super Admin announcements |
| roles, roles-handover | Admin vs Super Admin powers, the 2-admin limit, handing Super Admin to a new email |
| forgot | forgot-password codes by email (local fake mail server), limits, wrong codes, session revocation |
| no-govid | no government ID needed; removed endpoints stay removed |
| names | first / last name on Add user and Profile |
| suggest | username suggestions on Add user |
| sponsor | Sponsor ID on Add user, profile display, referral bonus to the named sponsor |
| summary | View Summary history, From / To, filters, totals, paging |
| business | Business this month (Left / Right by India day), public overview |
| flows | stake request -> confirm -> approve / reject, price-change check, 60/40 split, refunds, referral bonus |
| rewards | monthly returns released on the 25th at 9:30 PM India time: calendar edges, first release after a full month, catch-up, end of plan, completed months settled when a stake is withdrawn |
| rates | referral, matching, Earnings bonus and plan rates: admins see, only the Super Admin changes; when a change applies; late payouts keep the rate of their time |
| plan-lock | a stake keeps its plan name, rate, months, amounts and dates when the plan is edited or switched off; the database refuses changes; other members and other plans unaffected |
| matching | matching months in India time, no double counting, monthly reset |
| transfer | Coin Transfer: transaction password set / change / reset, recipient auto-suggest, emailed code bound to recipient and amount, balances and ledger on both sides, lockouts, simultaneous transfers |
| convert | conversions between own balances: Exchange to Earning (Super Admin only), Monthly Returns to Exchange (every member, free) |
| admin-login | admins and the Super Admin need an emailed code after the password; members don't; wrong, used and expired codes, limits, lock, sign-out on promotion |
| wallet-withdrawals | withdrawal from the Exchange Balance to an own wallet: 0.25% fee, address / amount checks, emailed code, coins held, cancel, processing, approve with Transaction ID, fail and refund, notices and emails |
| transfer-nomail | transfers switched off with a clear message when email is not set up |
| transfer-badmail | when the mail server refuses, the member is told the code was not sent and no code is left behind |
| assistant | help assistant against a local fake Claude API: model and settings sent, admin-only guide, page hint, message limits, per-user rate limit, refusals and errors, sign-in required |
| assistant-off | with no ANTHROPIC_API_KEY the assistant reports itself off and refuses questions |

`coin_switch.py` checks the switch from BDX to SOL (migration 036) on a realistic
BDX database: it builds the server from git HEAD (before the switch) to create the
data, then starts the new server on it and checks every converted balance, stake,
reward and deposit, the history kept in BDX, the member API, that it runs once, and
that a waiting BDX withdrawal stops it without changing anything. Run it with a
clean HEAD that is still on BDX: `python qa/coin_switch.py`.

`ui.js` (via `run_ui.py`) checks in the browser: theme toggle and persistence,
round figures, business chart, profile data, View Summary, the staking
confirmation flow, deposit page, chat, access control, Sponsor ID prefill, Nexus
links, landing page, forgot-password page, wrong-password message, the help guide
(search, answers, "On this page", admin topics, works with no AI key) and the AI
assistant (panel, safe links, Chat page overlap, phone layout), the top-right Log out
button, then sweeps
every page for every role for sideways scrolling, elements outside their card,
script errors and failed API calls.

Forgot-password email to a real inbox can't be tested here; check it by hand once
the SMTP settings are set in Railway.
