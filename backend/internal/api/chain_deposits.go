package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"math/big"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
)

// ---------- On-chain deposits (Step 6) ----------
//
// Every user gets their own receiving subaddress of the central Beldex wallet.
// Our own node runs a VIEW-ONLY copy of that wallet (it can see incoming BDX but
// holds no spend key), reachable only through bdxgate on Railway's private
// network. Every minute the watcher asks the wallet for incoming transfers and:
//
//   - records each one once, keyed by (tx hash, subaddress index);
//   - checks it arrived at the subaddress we gave that user, on account 0;
//   - credits the Exchange Balance only after BDX_MIN_CONFIRMATIONS blocks,
//     once unlocked and with no double-spend seen, exactly once (row lock +
//     status change in the same transaction as the credit).
//
// A user never submits a transaction hash; only the wallet's own view of the
// chain can create a credit. Beldex is a native coin (no token contract), so a
// transfer the wallet reports on its mainnet account is by construction BDX.

const chainDepositKind = "chain_deposit"

var txidRe = regexp.MustCompile(`^[0-9a-f]{64}$`)

var errWalletUnavailable = errors.New("deposit wallet unavailable")

// walletRPC calls the view-only wallet through bdxgate.
type walletRPC struct {
	url, token string
	hc         *http.Client
}

func (c *walletRPC) call(ctx context.Context, method string, params, out any) error {
	body, err := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": "0", "method": method, "params": params})
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.url+"/json_rpc", bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+c.token)
	resp, err := c.hc.Do(req)
	if err != nil {
		return fmt.Errorf("%w: %v", errWalletUnavailable, err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
		return fmt.Errorf("%w: %s returned HTTP %d", errWalletUnavailable, method, resp.StatusCode)
	}
	var env struct {
		Result json.RawMessage `json:"result"`
		Error  *struct {
			Code    int    `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 32<<20)).Decode(&env); err != nil {
		return fmt.Errorf("wallet rpc %s: bad response: %w", method, err)
	}
	if env.Error != nil {
		return fmt.Errorf("wallet rpc %s: %s (%d)", method, env.Error.Message, env.Error.Code)
	}
	if out != nil {
		return json.Unmarshal(env.Result, out)
	}
	return nil
}

// chainTransfer is one entry of get_transfers.
type chainTransfer struct {
	TxID            string `json:"txid"`
	Address         string `json:"address"`
	Amount          uint64 `json:"amount"` // atomic units
	Height          uint64 `json:"height"`
	Confirmations   uint64 `json:"confirmations"`
	UnlockTime      uint64 `json:"unlock_time"`
	DoubleSpendSeen bool   `json:"double_spend_seen"`
	Type            string `json:"type"`
	SubaddrIndex    struct {
		Major uint32 `json:"major"`
		Minor uint32 `json:"minor"`
	} `json:"subaddr_index"`
}

// atomicToBDX converts atomic units to a BDX amount with 8 decimals, rounding down.
func atomicToBDX(atomic uint64, decimals int) string {
	q := new(big.Int).SetUint64(atomic)
	switch {
	case decimals > 8:
		q.Quo(q, new(big.Int).Exp(big.NewInt(10), big.NewInt(int64(decimals-8)), nil))
	case decimals < 8:
		q.Mul(q, new(big.Int).Exp(big.NewInt(10), big.NewInt(int64(8-decimals)), nil))
	}
	s := q.String()
	if len(s) < 9 {
		s = strings.Repeat("0", 9-len(s)) + s
	}
	return s[:len(s)-8] + "." + s[len(s)-8:]
}

// unlocked reports whether a transfer's unlock_time has passed.
func (t chainTransfer) unlocked(walletHeight uint64, now time.Time) bool {
	switch {
	case t.UnlockTime == 0:
		return true
	case t.UnlockTime < 500_000_000: // a block height
		return t.UnlockTime <= walletHeight
	default: // a unix time
		return uint64(now.Unix()) >= t.UnlockTime
	}
}

// chainState is the watcher's last run, for the admin status view.
type chainState struct {
	mu           sync.Mutex
	scan         sync.Mutex // one scan at a time
	LastScanAt   *time.Time
	LastError    string
	WalletHeight uint64
}

func (s *Server) chainEnabled() bool { return s.wallet != nil }

// RunChainDeposits scans the deposit wallet every minute until ctx ends.
func (s *Server) RunChainDeposits(ctx context.Context) {
	if !s.chainEnabled() {
		slog.Info("on-chain deposits disabled (BDX_GATE_URL not set)")
		return
	}
	t := time.NewTicker(time.Minute)
	defer t.Stop()
	for {
		if n, err := s.ScanChainDeposits(ctx); err != nil && ctx.Err() == nil {
			slog.Error("chain deposits: scan", "err", err)
		} else if n > 0 {
			slog.Info("chain deposits: credited", "count", n)
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

// ScanChainDeposits records new transfers and credits confirmed ones; returns how many were credited.
func (s *Server) ScanChainDeposits(ctx context.Context) (credited int, err error) {
	s.chain.scan.Lock()
	defer s.chain.scan.Unlock()
	defer func() {
		now := time.Now()
		s.chain.mu.Lock()
		s.chain.LastScanAt = &now
		s.chain.LastError = ""
		if err != nil {
			s.chain.LastError = err.Error()
		}
		s.chain.mu.Unlock()
	}()

	cctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()

	var h struct {
		Height uint64 `json:"height"`
	}
	if err := s.wallet.call(cctx, "get_height", map[string]any{}, &h); err != nil {
		return 0, err
	}
	s.chain.mu.Lock()
	s.chain.WalletHeight = h.Height
	s.chain.mu.Unlock()

	var scanFrom uint64
	if err := s.db.QueryRow(cctx,
		`SELECT COALESCE((value->>'scan_from')::bigint, 0) FROM app_settings WHERE key = 'chain_deposits'`).Scan(&scanFrom); err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return 0, err
	}

	params := map[string]any{"in": true, "pool": true, "account_index": 0}
	if scanFrom > 0 {
		params["filter_by_height"] = true
		params["min_height"] = scanFrom - 1 // exclusive
	}
	var res struct {
		In   []chainTransfer `json:"in"`
		Pool []chainTransfer `json:"pool"`
	}
	if err := s.wallet.call(cctx, "get_transfers", params, &res); err != nil {
		return 0, err
	}

	now := time.Now()
	for _, t := range res.In {
		ok, err := s.recordChainTransfer(cctx, t, true, h.Height, now)
		if err != nil {
			return credited, err
		}
		if ok {
			credited++
		}
	}
	for _, t := range res.Pool {
		if _, err := s.recordChainTransfer(cctx, t, false, h.Height, now); err != nil {
			return credited, err
		}
	}

	// Next scan starts at the oldest transfer still waiting, but always looks a
	// little behind the wallet so nothing slips through between scans.
	lag := uint64(2*s.cfg.BDXMinConfirmations + 20)
	next := uint64(0)
	if h.Height > lag {
		next = h.Height - lag
	}
	var pendingMin *int64
	if err := s.db.QueryRow(cctx,
		`SELECT MIN(height) FROM chain_deposits WHERE status = 'pending' AND height IS NOT NULL`).Scan(&pendingMin); err != nil {
		return credited, err
	}
	if pendingMin != nil && uint64(*pendingMin) < next {
		next = uint64(*pendingMin)
	}
	if next < scanFrom && pendingMin == nil {
		next = scanFrom // never move backwards without a reason
	}
	_, err = s.db.Exec(cctx, `
		INSERT INTO app_settings (key, value, updated_at) VALUES ('chain_deposits', jsonb_build_object('scan_from', $1::bigint), now())
		ON CONFLICT (key) DO UPDATE SET value = app_settings.value || EXCLUDED.value, updated_at = now()`, int64(next))
	return credited, err
}

// recordChainTransfer stores or refreshes one transfer and credits it once it is final.
func (s *Server) recordChainTransfer(ctx context.Context, t chainTransfer, inChain bool, walletHeight uint64, now time.Time) (bool, error) {
	idx := t.SubaddrIndex.Minor
	if t.SubaddrIndex.Major != 0 || idx == 0 || t.Amount == 0 || !txidRe.MatchString(t.TxID) || idx > 1<<30 {
		return false, nil // not one of our per-user subaddresses (index 0 = central address)
	}
	amount := atomicToBDX(t.Amount, s.cfg.BDXAtomicDecimals)
	if strings.Trim(amount, "0.") == "" {
		return false, nil // dust below 0.00000001 BDX
	}

	var userID, address string
	err := s.db.QueryRow(ctx, `SELECT id::text, bdx_deposit_address FROM users WHERE bdx_subaddr_index = $1`, int64(idx)).Scan(&userID, &address)
	if errors.Is(err, pgx.ErrNoRows) {
		slog.Warn("chain deposits: transfer to unassigned subaddress ignored", "txid", t.TxID, "index", idx)
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if t.Address != "" && t.Address != address {
		slog.Error("chain deposits: subaddress mismatch, not recorded", "txid", t.TxID, "index", idx)
		return false, nil
	}

	var height *int64
	conf := int64(0)
	if inChain && t.Height > 0 {
		hh := int64(t.Height)
		height = &hh
		conf = int64(min(t.Confirmations, 1<<31-1))
	}
	_, err = s.db.Exec(ctx, `
		INSERT INTO chain_deposits (txid, subaddr_index, user_id, address, amount_atomic, amount, height, confirmations, unlock_time)
		VALUES ($1, $2, $3, $4, $5::numeric, $6::numeric, $7, $8, $9)
		ON CONFLICT ON CONSTRAINT chain_deposits_tx_subaddr DO UPDATE
		SET height = EXCLUDED.height, confirmations = EXCLUDED.confirmations, updated_at = now()
		WHERE chain_deposits.status = 'pending'`,
		t.TxID, int64(idx), userID, address, fmt.Sprint(t.Amount), amount, height, conf, int64(min(t.UnlockTime, 1<<62)))
	if err != nil {
		return false, err
	}

	if !inChain || conf < int64(s.cfg.BDXMinConfirmations) || t.DoubleSpendSeen || !t.unlocked(walletHeight, now) {
		return false, nil
	}
	return s.creditChainDeposit(ctx, t.TxID, int64(idx))
}

// creditChainDeposit credits a pending deposit exactly once.
func (s *Server) creditChainDeposit(ctx context.Context, txid string, idx int64) (bool, error) {
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return false, err
	}
	defer tx.Rollback(ctx)

	var id, userID, amount string
	err = tx.QueryRow(ctx, `
		SELECT id::text, user_id::text, amount::text FROM chain_deposits
		WHERE txid = $1 AND subaddr_index = $2 AND status = 'pending' FOR UPDATE`, txid, idx).Scan(&id, &userID, &amount)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil // already credited
	}
	if err != nil {
		return false, err
	}
	if _, err := tx.Exec(ctx, `UPDATE chain_deposits SET status = 'credited', credited_at = now(), updated_at = now() WHERE id = $1`, id); err != nil {
		return false, err
	}
	if err := creditBucket(ctx, tx, userID, coinSymbol, bucketExchange, amount); err != nil {
		return false, err
	}
	if err := addLedgerBucket(ctx, tx, userID, coinSymbol, bucketExchange, amount, false, chainDepositKind, &id, "Beldex tx "+txid); err != nil {
		return false, err
	}
	if err := tx.Commit(ctx); err != nil {
		return false, err
	}
	slog.Info("chain deposits: credited", "deposit", id, "user", userID, "amount", amount, "txid", txid)
	return true, nil
}

// ---------- endpoints ----------

// handleMyDepositAddress returns (creating on first use) the user's own deposit subaddress.
func (s *Server) handleMyDepositAddress(w http.ResponseWriter, r *http.Request) {
	res := map[string]any{"enabled": s.chainEnabled(), "coin_symbol": coinSymbol,
		"network": "Beldex mainnet (native BDX)", "min_confirmations": s.cfg.BDXMinConfirmations}
	if !s.chainEnabled() {
		writeJSON(w, http.StatusOK, res)
		return
	}
	ctx := r.Context()
	uid := currentUser(r).ID
	tx, err := s.db.Begin(ctx)
	if err != nil {
		serverError(w, err, "deposit address")
		return
	}
	defer tx.Rollback(ctx)

	var addr *string
	if err := tx.QueryRow(ctx, `SELECT bdx_deposit_address FROM users WHERE id = $1 FOR UPDATE`, uid).Scan(&addr); err != nil {
		serverError(w, err, "deposit address")
		return
	}
	if addr == nil {
		a, err := s.newSubaddress(ctx, tx, uid)
		if err != nil {
			if errors.Is(err, errWalletUnavailable) {
				slog.Warn("deposit address: wallet unavailable", "err", err)
				writeError(w, http.StatusServiceUnavailable, "your deposit address can't be created right now; please try again in a few minutes")
				return
			}
			serverError(w, err, "create deposit address")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			serverError(w, err, "deposit address")
			return
		}
		addr = &a
	}
	res["address"] = *addr
	writeJSON(w, http.StatusOK, res)
}

// newSubaddress asks the wallet for a fresh subaddress and assigns it to the user.
func (s *Server) newSubaddress(ctx context.Context, tx pgx.Tx, uid string) (string, error) {
	cctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	for range 5 {
		var out struct {
			Address      string `json:"address"`
			AddressIndex uint32 `json:"address_index"`
		}
		if err := s.wallet.call(cctx, "create_address", map[string]any{"account_index": 0, "label": "user " + uid}, &out); err != nil {
			return "", err
		}
		if out.AddressIndex == 0 || !bdxAddressRe.MatchString(out.Address) {
			return "", fmt.Errorf("wallet returned an invalid subaddress (index %d)", out.AddressIndex)
		}
		// A wallet rebuilt from the same keys hands out indexes again from 1; skip
		// any already given to someone (same keys => same index gives same address).
		var taken bool
		if err := tx.QueryRow(cctx, `SELECT EXISTS (SELECT 1 FROM users WHERE bdx_subaddr_index = $1 OR bdx_deposit_address = $2)`,
			int64(out.AddressIndex), out.Address).Scan(&taken); err != nil {
			return "", err
		}
		if taken {
			continue
		}
		if _, err := tx.Exec(cctx, `UPDATE users SET bdx_subaddr_index = $2, bdx_deposit_address = $3, updated_at = now() WHERE id = $1`,
			uid, int64(out.AddressIndex), out.Address); err != nil {
			return "", err
		}
		return out.Address, nil
	}
	return "", errors.New("wallet kept returning subaddresses that are already assigned")
}

type chainDepositRow struct {
	ID            string     `db:"id" json:"id"`
	TxID          string     `db:"txid" json:"txid"`
	Amount        string     `db:"amount" json:"amount"`
	Height        *int64     `db:"height" json:"height"`
	Confirmations int        `db:"confirmations" json:"confirmations"`
	Status        string     `db:"status" json:"status"`
	FirstSeenAt   time.Time  `db:"first_seen_at" json:"first_seen_at"`
	CreditedAt    *time.Time `db:"credited_at" json:"credited_at"`
}

const chainDepositCols = `c.id::text AS id, c.txid, c.amount::text AS amount, c.height, c.confirmations, c.status, c.first_seen_at, c.credited_at`

func (s *Server) handleMyChainDeposits(w http.ResponseWriter, r *http.Request) {
	limit, offset := pagination(r)
	list, err := queryList[chainDepositRow](r.Context(), s.db, `SELECT `+chainDepositCols+` FROM chain_deposits c
		WHERE c.user_id = $1 ORDER BY c.first_seen_at DESC LIMIT $2 OFFSET $3`, currentUser(r).ID, limit, offset)
	if err != nil {
		serverError(w, err, "list chain deposits")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"min_confirmations": s.cfg.BDXMinConfirmations, "deposits": list})
}

type adminChainDepositRow struct {
	chainDepositRow
	UserID   string  `db:"user_id" json:"user_id"`
	UserName string  `db:"user_name" json:"user_name"`
	Username *string `db:"username" json:"username"`
	CryptoID *string `db:"crypto_id" json:"crypto_id"`
	Address  string  `db:"address" json:"address"`
}

// handleAdminChainDeposits: ?status=all (default) | pending | credited, ?q= user or tx hash.
func (s *Server) handleAdminChainDeposits(w http.ResponseWriter, r *http.Request) {
	limit, offset := pagination(r)
	status := r.URL.Query().Get("status")
	switch status {
	case "":
		status = "all"
	case "all", "pending", "credited":
	default:
		writeError(w, http.StatusBadRequest, "status must be all, pending or credited")
		return
	}
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	if len(q) > 100 {
		q = q[:100]
	}
	list, err := queryList[adminChainDepositRow](r.Context(), s.db, `
		SELECT `+chainDepositCols+`, u.id::text AS user_id, u.full_name AS user_name, u.username, u.crypto_id, c.address
		FROM chain_deposits c JOIN users u ON u.id = c.user_id
		WHERE ($1 = 'all' OR c.status = $1)
		  AND ($2 = '' OR u.full_name ILIKE $3 OR u.username ILIKE $3 OR u.email ILIKE $3 OR u.crypto_id ILIKE $3 OR c.txid ILIKE $3)
		ORDER BY c.first_seen_at DESC LIMIT $4 OFFSET $5`, status, q, "%"+escapeLike(q)+"%", limit, offset)
	if err != nil {
		serverError(w, err, "list chain deposits")
		return
	}
	s.chain.mu.Lock()
	st := map[string]any{"enabled": s.chainEnabled(), "min_confirmations": s.cfg.BDXMinConfirmations,
		"wallet_height": s.chain.WalletHeight, "last_scan_at": s.chain.LastScanAt, "last_error": s.chain.LastError}
	s.chain.mu.Unlock()
	writeJSON(w, http.StatusOK, map[string]any{"status": st, "deposits": list})
}
