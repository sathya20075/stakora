package api

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"math/big"
	"net/http"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
)

// ---------- Deposit requests ----------
//
// A user requests BDX for a package in one of two ways:
//
//   - From their supervisor (the user they are placed under in the binary
//     tree), who provides the BDX from their own balance.
//   - From an exchange: the user sent BDX to Make A Deal's central wallet and
//     submits the Transaction ID with a screenshot as proof. These always go
//     to the admins, who check the proof.
//
// An admin sees every request and can approve (credited by Make A Deal) or
// reject it. Nothing is credited until someone approves.

const (
	depositsKey        = "deposits"
	maxPendingDeposits = 5
	maxDepositAmount   = 100_000_000 // per request, guards against typos
	depositKind        = "deposit"
	depositGivenKind   = "deposit_provided" // the supervisor's side of a deposit they provided

	maxProofBytes       = 3 << 20         // screenshot size limit (decoded)
	maxExchangeBodySize = 4<<20 + 256<<10 // base64 screenshot plus the other fields
)

var (
	// Beldex addresses are base58; standard, integrated and sub-addresses are ~95-110 chars.
	bdxAddressRe = regexp.MustCompile(`^[1-9A-HJ-NP-Za-km-z]{90,120}$`)
)

type depositSetting struct {
	Enabled      bool   `json:"enabled"`
	Address      string `json:"address"`
	Instructions string `json:"instructions"`
}

func loadDepositSetting(ctx context.Context, q dbtx) (*depositSetting, error) {
	var raw []byte
	err := q.QueryRow(ctx, `SELECT value FROM app_settings WHERE key = $1`, depositsKey).Scan(&raw)
	if errors.Is(err, pgx.ErrNoRows) {
		return &depositSetting{}, nil
	}
	if err != nil {
		return nil, err
	}
	var st depositSetting
	if err := json.Unmarshal(raw, &st); err != nil {
		return nil, err
	}
	return &st, nil
}

func (st *depositSetting) open() bool { return st.Enabled && st.Address != "" }

type depositRow struct {
	ID             string     `db:"id" json:"id"`
	Status         string     `db:"status" json:"status"`
	Amount         string     `db:"amount" json:"amount"`
	CreditedAmount *string    `db:"credited_amount" json:"credited_amount"`
	USDTAmount     *string    `db:"usdt_amount" json:"usdt_amount"` // package price in USDT
	BDXPrice       *string    `db:"bdx_price" json:"bdx_price"`     // USDT per BDX used to convert
	TxHash         *string    `db:"tx_hash" json:"tx_hash"`         // only on requests made before supervisors
	Supervisor     *string    `db:"supervisor" json:"supervisor"`   // username the request went to; null = admins
	SupervisorName *string    `db:"supervisor_name" json:"supervisor_name"`
	Source         *string    `db:"source" json:"source"` // supervisor | admin, once approved
	PlanID         *string    `db:"plan_id" json:"plan_id"`
	PlanName       *string    `db:"plan_name" json:"plan_name"`
	UserNote       *string    `db:"user_note" json:"user_note"`
	RequestedAt    time.Time  `db:"requested_at" json:"requested_at"`
	DecidedAt      *time.Time `db:"decided_at" json:"decided_at"`
	DecidedBy      *string    `db:"decided_by" json:"decided_by"`
	RejectReason   *string    `db:"reject_reason" json:"reject_reason"`
	HasProof       bool       `db:"has_proof" json:"has_proof"` // an exchange deposit with a screenshot
}

const depositCols = `d.id::text AS id, d.status, d.amount::text AS amount, d.credited_amount::text AS credited_amount,
	d.usdt_amount::text AS usdt_amount, d.bdx_price::text AS bdx_price,
	d.tx_hash, sv.username AS supervisor, sv.full_name AS supervisor_name, d.source, d.plan_id::text AS plan_id, pl.name AS plan_name, d.user_note, d.requested_at, d.decided_at, dd.username AS decided_by, d.reject_reason,
	EXISTS (SELECT 1 FROM deposit_proofs dp WHERE dp.deposit_id = d.id) AS has_proof`

const depositFrom = `FROM deposits d LEFT JOIN users dd ON dd.id = d.decided_by LEFT JOIN staking_plans pl ON pl.id = d.plan_id
	LEFT JOIN users sv ON sv.id = d.supervisor_id`

// ---------- user endpoints ----------

// handleDepositInfo tells the app whether deposits are open and where to send BDX.
func (s *Server) handleDepositInfo(w http.ResponseWriter, r *http.Request) {
	st, err := loadDepositSetting(r.Context(), s.db)
	if err != nil {
		serverError(w, err, "load deposit settings")
		return
	}
	res := map[string]any{"open": st.open(), "coin_symbol": coinSymbol, "max_pending": maxPendingDeposits, "supervisor": nil}
	var svUser *string
	var svName string
	err = s.db.QueryRow(r.Context(), `
		SELECT p.username, p.full_name FROM users u JOIN users p ON p.id = u.placement_parent_id
		WHERE u.id = $1`, currentUser(r).ID).Scan(&svUser, &svName)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		serverError(w, err, "load supervisor")
		return
	}
	if err == nil {
		res["supervisor"] = map[string]any{"username": svUser, "full_name": svName}
	}
	if st.open() {
		res["address"] = st.Address
		res["instructions"] = st.Instructions
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleMyDeposits(w http.ResponseWriter, r *http.Request) {
	limit, offset := pagination(r)
	list, err := queryList[depositRow](r.Context(), s.db, `SELECT `+depositCols+` `+depositFrom+`
		WHERE d.user_id = $1 ORDER BY d.requested_at DESC LIMIT $2 OFFSET $3`, currentUser(r).ID, limit, offset)
	if err != nil {
		serverError(w, err, "list deposits")
		return
	}
	writeJSON(w, http.StatusOK, list)
}

type createDepositReq struct {
	PlanID    string `json:"plan_id"`    // the package the user is depositing for
	Amount    string `json:"amount"`     // the package price in USDT
	BDXAmount string `json:"bdx_amount"` // optional: the BDX quantity the user confirmed
	Note      string `json:"note"`
}

func validDepositAmount(a string) bool {
	if !positiveAmount(a) {
		return false
	}
	f, ok := new(big.Float).SetString(a)
	return ok && f.Cmp(big.NewFloat(maxDepositAmount)) <= 0
}

// handleCreateDeposit records a deposit request to the user's supervisor (or
// the admins if they have none). Nothing is credited yet.
func (s *Server) handleCreateDeposit(w http.ResponseWriter, r *http.Request) {
	var req createDepositReq
	if !decodeJSON(w, r, &req) {
		return
	}
	s.createDeposit(w, r, req, nil)
}

// exchangeProof is the evidence for an exchange deposit.
type exchangeProof struct {
	txHash      string
	contentType string
	data        []byte
}

type exchangeDepositReq struct {
	createDepositReq
	TxID       string `json:"tx_id"`      // the transfer's transaction hash, as the exchange shows it
	Screenshot string `json:"screenshot"` // data:image/...;base64,... or plain base64
}

// handleCreateExchangeDeposit records a deposit the user sent from an exchange
// to Make A Deal's wallet, with the Transaction ID and a screenshot as proof.
// It always goes to the admins. Nothing is credited until an admin approves.
func (s *Server) handleCreateExchangeDeposit(w http.ResponseWriter, r *http.Request) {
	var req exchangeDepositReq
	if !decodeJSONLimit(w, r, &req, maxExchangeBodySize) {
		return
	}
	txHash := strings.ToLower(strings.TrimSpace(req.TxID))
	if !txidRe.MatchString(txHash) {
		writeError(w, http.StatusBadRequest, "the Transaction ID must be the 64-character transaction hash shown by the exchange (letters a-f and digits)")
		return
	}
	data, ctype, msg := decodeProofImage(req.Screenshot)
	if msg != "" {
		writeError(w, http.StatusBadRequest, msg)
		return
	}
	s.createDeposit(w, r, req.createDepositReq, &exchangeProof{txHash: txHash, contentType: ctype, data: data})
}

// decodeProofImage decodes a screenshot sent as a data URL or plain base64 and
// checks it is a JPEG, PNG or WebP image within the size limit. The type is
// taken from the bytes, not from what the client claimed.
func decodeProofImage(in string) (data []byte, contentType, problem string) {
	if strings.TrimSpace(in) == "" {
		return nil, "", "please attach a screenshot of the transaction"
	}
	return decodeImage(in, "screenshot")
}

// decodeImage decodes a data URL or plain base64 image (JPEG, PNG or WebP,
// up to 3 MB); noun names it in error messages ("screenshot", "image").
func decodeImage(in, noun string) (data []byte, contentType, problem string) {
	in = strings.TrimSpace(in)
	if strings.HasPrefix(in, "data:") {
		i := strings.Index(in, ",")
		if i < 0 || !strings.HasSuffix(in[:i], ";base64") {
			return nil, "", "the " + noun + " could not be read"
		}
		in = in[i+1:]
	}
	if base64.StdEncoding.DecodedLen(len(in)) > maxProofBytes+3 {
		return nil, "", "the " + noun + " is too large (3 MB at most)"
	}
	data, err := base64.StdEncoding.DecodeString(in)
	if err != nil || len(data) == 0 {
		return nil, "", "the " + noun + " could not be read"
	}
	if len(data) > maxProofBytes {
		return nil, "", "the " + noun + " is too large (3 MB at most)"
	}
	switch ct := http.DetectContentType(data); ct {
	case "image/jpeg", "image/png", "image/webp":
		return data, ct, ""
	default:
		return nil, "", "the " + noun + " must be a JPG, PNG or WebP image"
	}
}

// createDeposit validates and stores a deposit request; ex is set for an
// exchange deposit (sent to the admins, with its proof).
func (s *Server) createDeposit(w http.ResponseWriter, r *http.Request, req createDepositReq, ex *exchangeProof) {
	req.Amount = strings.TrimSpace(req.Amount)
	req.Note = strings.TrimSpace(req.Note)
	req.PlanID = strings.TrimSpace(req.PlanID)
	req.BDXAmount = strings.TrimSpace(req.BDXAmount)
	switch {
	case !uuidRe.MatchString(req.PlanID):
		writeError(w, http.StatusBadRequest, "please choose a package")
		return
	case !validDepositAmount(req.Amount):
		writeError(w, http.StatusBadRequest, "amount must be the package price in "+quoteCurrency+", with up to 8 decimals")
		return
	case req.BDXAmount != "" && !positiveAmount(req.BDXAmount):
		writeError(w, http.StatusBadRequest, "bdx_amount must be a positive number with up to 8 decimals")
		return
	case utf8.RuneCountInString(req.Note) > 200:
		writeError(w, http.StatusBadRequest, "note must be at most 200 characters")
		return
	}
	ctx := r.Context()
	st, err := loadDepositSetting(ctx, s.db)
	if err != nil {
		serverError(w, err, "load deposit settings")
		return
	}
	if !st.open() {
		writeError(w, http.StatusBadRequest, "deposits are not open yet")
		return
	}
	userID := currentUser(r).ID
	quote, err := bdxPrice.quote(ctx)
	if err != nil {
		writePriceError(w, err)
		return
	}

	tx, err := s.db.Begin(ctx)
	if err != nil {
		serverError(w, err, "begin tx")
		return
	}
	defer tx.Rollback(ctx)
	// Serialise this user's requests so the pending cap cannot be raced.
	if _, err := tx.Exec(ctx, `SELECT 1 FROM users WHERE id = $1 FOR UPDATE`, userID); err != nil {
		serverError(w, err, "lock user")
		return
	}
	var pending int
	if err := tx.QueryRow(ctx, `SELECT count(*) FROM deposits WHERE user_id = $1 AND status = 'pending'`, userID).Scan(&pending); err != nil {
		serverError(w, err, "count pending")
		return
	}
	if pending >= maxPendingDeposits {
		writeError(w, http.StatusBadRequest, "you already have deposit requests waiting; please wait for your supervisor or an admin to review them")
		return
	}
	// The amount must fit the chosen package, like a stake on that package would.
	var planOK, inRange bool
	var minAmt, maxAmt string
	err = tx.QueryRow(ctx, `
		SELECT is_active AND asset = $2, $3::numeric BETWEEN min_amount AND max_amount,
		       min_amount::text, max_amount::text
		FROM staking_plans WHERE id = $1`, req.PlanID, coinSymbol, req.Amount).Scan(&planOK, &inRange, &minAmt, &maxAmt)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && !planOK) {
		writeError(w, http.StatusBadRequest, "that package is not available")
		return
	}
	if err != nil {
		serverError(w, err, "load package")
		return
	}
	minAmt, maxAmt = trimZeros(minAmt), trimZeros(maxAmt)
	if !inRange {
		if minAmt == maxAmt {
			writeError(w, http.StatusBadRequest, "this package costs exactly "+minAmt+" "+quoteCurrency)
		} else {
			writeError(w, http.StatusBadRequest, "for this package the amount must be between "+minAmt+" and "+maxAmt+" "+quoteCurrency)
		}
		return
	}
	// Convert the USDT price to BDX at the live rate.
	usdt := req.Amount
	bdx, err := bdxForUSDT(ctx, tx, usdt, quote.Price)
	if err != nil {
		serverError(w, err, "convert price")
		return
	}
	if req.BDXAmount != "" {
		drifted, err := quoteDrifted(ctx, tx, req.BDXAmount, bdx)
		if err != nil {
			serverError(w, err, "check quote")
			return
		}
		if drifted {
			writeJSON(w, http.StatusConflict, map[string]any{
				"error":      "the " + coinSymbol + " price has changed; this package now needs " + trimZeros(bdx) + " " + coinSymbol + ". Please review and submit again.",
				"bdx_amount": bdx, "bdx_price": quote.Price, "price_at": quote.FetchedAt,
			})
			return
		}
	}
	// A supervisor request goes to the user's placed-under parent (none: admins
	// only); an exchange deposit always goes to the admins.
	var txHash *string
	if ex != nil {
		txHash = &ex.txHash
	}
	var id string
	err = tx.QueryRow(ctx, `
		INSERT INTO deposits (user_id, asset, amount, user_note, plan_id, supervisor_id, usdt_amount, bdx_price, tx_hash)
		SELECT $1, $2, $3::numeric, $4, $5, CASE WHEN $8::text IS NULL THEN placement_parent_id END,
		       $6::numeric, $7::numeric, $8 FROM users WHERE id = $1
		RETURNING id::text`,
		userID, coinSymbol, bdx, nullIfEmpty(req.Note), req.PlanID, usdt, quote.Price, txHash).Scan(&id)
	if isUniqueViolationOn(err, "deposits_tx_hash_once") {
		writeError(w, http.StatusConflict, "this Transaction ID has already been submitted")
		return
	}
	if err != nil {
		serverError(w, err, "insert deposit")
		return
	}
	if ex != nil {
		if _, err := tx.Exec(ctx, `INSERT INTO deposit_proofs (deposit_id, content_type, size_bytes, data) VALUES ($1, $2, $3, $4)`,
			id, ex.contentType, len(ex.data), ex.data); err != nil {
			serverError(w, err, "save proof")
			return
		}
	}
	if err := tx.Commit(ctx); err != nil {
		serverError(w, err, "commit")
		return
	}
	details := map[string]string{"usdt": usdt, "bdx": bdx, "bdx_price": quote.Price, "plan_id": req.PlanID}
	if ex != nil {
		details["method"] = "exchange"
		details["tx_hash"] = ex.txHash
	}
	s.audit(ctx, userID, "deposit.request", id, details, s.clientIP(r))
	s.writeDeposit(w, r, http.StatusCreated, id)
}

func (s *Server) writeDeposit(w http.ResponseWriter, r *http.Request, status int, id string) {
	list, err := queryList[depositRow](r.Context(), s.db, `SELECT `+depositCols+` `+depositFrom+` WHERE d.id = $1`, id)
	if err != nil || len(list) == 0 {
		serverError(w, err, "reload deposit")
		return
	}
	writeJSON(w, status, list[0])
}

// ---------- admin endpoints ----------

type adminDepositRow struct {
	depositRow
	UserID        string  `db:"user_id" json:"user_id"`
	UserName      string  `db:"user_name" json:"user_name"`
	Username      *string `db:"username" json:"username"`
	CryptoID      string  `db:"crypto_id" json:"crypto_id"`
	Email         string  `db:"email" json:"email"`
	UserStatus    string  `db:"user_status" json:"user_status"`
	WalletBalance string  `db:"wallet_balance" json:"wallet_balance"`
}

// handleAdminListDeposits: ?status=pending (default) | approved | rejected | all, ?q= search.
func (s *Server) handleAdminListDeposits(w http.ResponseWriter, r *http.Request) {
	limit, offset := pagination(r)
	status := r.URL.Query().Get("status")
	switch status {
	case "", "pending":
		status = "pending"
	case "approved", "rejected", "all":
	default:
		writeError(w, http.StatusBadRequest, "status must be pending, approved, rejected or all")
		return
	}
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	if len(q) > 100 {
		q = q[:100]
	}
	order := "d.requested_at ASC" // work the queue oldest first
	if status != "pending" {
		order = "COALESCE(d.decided_at, d.requested_at) DESC"
	}
	list, err := queryList[adminDepositRow](r.Context(), s.db, `
		SELECT `+depositCols+`,
		       u.id::text AS user_id, u.full_name AS user_name, u.username, u.crypto_id, u.email, u.status AS user_status,
		       COALESCE((SELECT balance FROM wallets wl WHERE wl.user_id = u.id AND wl.asset = d.asset), 0)::text AS wallet_balance
		`+depositFrom+` JOIN users u ON u.id = d.user_id
		WHERE ($1 = 'all' OR d.status = $1)
		  AND ($2 = '' OR u.full_name ILIKE $3 OR u.username ILIKE $3 OR u.email ILIKE $3
		       OR u.crypto_id ILIKE $3 OR d.tx_hash ILIKE $3 OR sv.username ILIKE $3)
		ORDER BY `+order+` LIMIT $4 OFFSET $5`, status, q, "%"+escapeLike(q)+"%", limit, offset)
	if err != nil {
		serverError(w, err, "list deposits")
		return
	}
	writeJSON(w, http.StatusOK, list)
}

// loadPendingDeposit locks a deposit request; writes 404/409 and returns ok=false otherwise.
// supervisorID limits it to requests sent to that supervisor ("" = any, for admins).
func loadPendingDeposit(w http.ResponseWriter, r *http.Request, tx pgx.Tx, id, supervisorID string) (userID, amount string, ok bool) {
	var status string
	var decidedBy *string
	err := tx.QueryRow(r.Context(), `
		SELECT d.user_id::text, d.amount::text, d.status, dd.username
		FROM deposits d LEFT JOIN users dd ON dd.id = d.decided_by
		WHERE d.id = $1 AND ($2 = '' OR d.supervisor_id::text = $2) FOR UPDATE OF d`, id, supervisorID).Scan(&userID, &amount, &status, &decidedBy)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusNotFound, "deposit request not found")
		return "", "", false
	}
	if err != nil {
		serverError(w, err, "load deposit")
		return "", "", false
	}
	if status != "pending" {
		by := ""
		if decidedBy != nil {
			by = " by @" + *decidedBy
		}
		writeError(w, http.StatusConflict, "this deposit was already "+status+by)
		return "", "", false
	}
	return userID, amount, true
}

type approveDepositReq struct {
	// Optional: the amount actually received, if it differs from the claim.
	Amount string `json:"amount"`
}

// handleAdminApproveDeposit credits the user's wallet with the amount received.
func (s *Server) handleAdminApproveDeposit(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	var req approveDepositReq
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 64<<10))
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid body")
		return
	}
	if len(bytes.TrimSpace(body)) > 0 { // the body is optional
		dec := json.NewDecoder(bytes.NewReader(body))
		dec.DisallowUnknownFields()
		if err := dec.Decode(&req); err != nil || dec.More() {
			writeError(w, http.StatusBadRequest, "invalid JSON body")
			return
		}
	}
	req.Amount = strings.TrimSpace(req.Amount)
	if req.Amount != "" && !validDepositAmount(req.Amount) {
		writeError(w, http.StatusBadRequest, "amount must be a positive number with up to 8 decimals")
		return
	}
	ctx := r.Context()
	actor := currentUser(r).ID
	tx, err := s.db.Begin(ctx)
	if err != nil {
		serverError(w, err, "begin tx")
		return
	}
	defer tx.Rollback(ctx)
	userID, claimed, ok := loadPendingDeposit(w, r, tx, id, "")
	if !ok {
		return
	}
	credit := claimed
	if req.Amount != "" {
		credit = req.Amount
	}
	if _, err := tx.Exec(ctx, `
		UPDATE deposits SET status = 'approved', credited_amount = $3::numeric, decided_at = now(), decided_by = $2,
		       source = 'admin'
		WHERE id = $1`, id, actor, credit); err != nil {
		serverError(w, err, "approve deposit")
		return
	}
	if err := creditWallet(ctx, tx, userID, coinSymbol, credit); err != nil {
		serverError(w, err, "credit wallet")
		return
	}
	if err := addLedger(ctx, tx, userID, coinSymbol, credit, false, depositKind, &id, "Deposit approved"); err != nil {
		serverError(w, err, "ledger")
		return
	}
	if err := tx.Commit(ctx); err != nil {
		serverError(w, err, "commit")
		return
	}
	s.audit(ctx, actor, "admin.deposit_approve", id,
		map[string]string{"user_id": userID, "claimed": claimed, "credited": credit}, s.clientIP(r))
	s.writeDeposit(w, r, http.StatusOK, id)
}

// handleAdminRejectDeposit rejects a request; nothing was credited, so nothing is reversed.
func (s *Server) handleAdminRejectDeposit(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	var req rejectStakeReq
	if !decodeJSON(w, r, &req) {
		return
	}
	reason := strings.TrimSpace(req.Reason)
	if n := utf8.RuneCountInString(reason); n < 3 || n > 200 {
		writeError(w, http.StatusBadRequest, "please give a reason of 3-200 characters (the user will see it)")
		return
	}
	ctx := r.Context()
	actor := currentUser(r).ID
	tx, err := s.db.Begin(ctx)
	if err != nil {
		serverError(w, err, "begin tx")
		return
	}
	defer tx.Rollback(ctx)
	userID, amount, ok := loadPendingDeposit(w, r, tx, id, "")
	if !ok {
		return
	}
	if _, err := tx.Exec(ctx, `
		UPDATE deposits SET status = 'rejected', reject_reason = $3, decided_at = now(), decided_by = $2
		WHERE id = $1`, id, actor, reason); err != nil {
		serverError(w, err, "reject deposit")
		return
	}
	if err := tx.Commit(ctx); err != nil {
		serverError(w, err, "commit")
		return
	}
	s.audit(ctx, actor, "admin.deposit_reject", id,
		map[string]string{"user_id": userID, "amount": amount, "reason": reason}, s.clientIP(r))
	s.writeDeposit(w, r, http.StatusOK, id)
}

func (s *Server) handleAdminGetDepositSettings(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	st, err := loadDepositSetting(ctx, s.db)
	if err != nil {
		serverError(w, err, "load deposit settings")
		return
	}
	var pendingCount int
	var pendingAmount, approvedTotal string
	if err := s.db.QueryRow(ctx, `
		SELECT count(*) FILTER (WHERE status = 'pending'),
		       COALESCE(SUM(amount) FILTER (WHERE status = 'pending'), 0)::text,
		       COALESCE(SUM(credited_amount) FILTER (WHERE status = 'approved'), 0)::text
		FROM deposits WHERE asset = $1`, coinSymbol).Scan(&pendingCount, &pendingAmount, &approvedTotal); err != nil {
		serverError(w, err, "deposit totals")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"settings": st, "coin_symbol": coinSymbol,
		"pending_count": pendingCount, "pending_amount": pendingAmount, "approved_total": approvedTotal,
	})
}

type updateDepositSettingsReq struct {
	Enabled      *bool   `json:"enabled"`
	Address      *string `json:"address"`
	Instructions *string `json:"instructions"`
}

func (s *Server) handleAdminUpdateDepositSettings(w http.ResponseWriter, r *http.Request) {
	var req updateDepositSettingsReq
	if !decodeJSON(w, r, &req) {
		return
	}
	ctx := r.Context()
	st, err := loadDepositSetting(ctx, s.db)
	if err != nil {
		serverError(w, err, "load deposit settings")
		return
	}
	if req.Address != nil {
		a := strings.TrimSpace(*req.Address)
		if a != "" && !bdxAddressRe.MatchString(a) {
			writeError(w, http.StatusBadRequest, "that does not look like a "+coinSymbol+" wallet address")
			return
		}
		st.Address = a
	}
	if req.Instructions != nil {
		t := strings.TrimSpace(*req.Instructions)
		if utf8.RuneCountInString(t) > 500 {
			writeError(w, http.StatusBadRequest, "instructions must be at most 500 characters")
			return
		}
		st.Instructions = t
	}
	if req.Enabled != nil {
		st.Enabled = *req.Enabled
	}
	if st.Enabled && st.Address == "" {
		writeError(w, http.StatusBadRequest, "set Make A Deal's "+coinSymbol+" wallet address before opening deposits")
		return
	}
	raw, _ := json.Marshal(st)
	actor := currentUser(r).ID
	if _, err := s.db.Exec(ctx, `
		INSERT INTO app_settings (key, value, updated_at, updated_by) VALUES ($1, $2::jsonb, now(), $3)
		ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now(), updated_by = EXCLUDED.updated_by`,
		depositsKey, string(raw), actor); err != nil {
		serverError(w, err, "save deposit settings")
		return
	}
	s.audit(ctx, actor, "admin.deposit_settings", depositsKey, st, s.clientIP(r))
	s.handleAdminGetDepositSettings(w, r)
}

type depositUserRow struct {
	UserID         string     `db:"user_id" json:"user_id"`
	UserName       string     `db:"user_name" json:"user_name"`
	Username       *string    `db:"username" json:"username"`
	CryptoID       string     `db:"crypto_id" json:"crypto_id"`
	Email          string     `db:"email" json:"email"`
	ApprovedCount  int        `db:"approved_count" json:"approved_count"`
	TotalDeposited string     `db:"total_deposited" json:"total_deposited"`
	PendingCount   int        `db:"pending_count" json:"pending_count"`
	PendingAmount  string     `db:"pending_amount" json:"pending_amount"`
	RejectedCount  int        `db:"rejected_count" json:"rejected_count"`
	LastRequestAt  *time.Time `db:"last_request_at" json:"last_request_at"`
}

// handleAdminDepositsByUser is the deposit register: for every user who has
// made a deposit request, their crypto ID and how much has been deposited.
func (s *Server) handleAdminDepositsByUser(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	users, err := queryList[depositUserRow](ctx, s.db, `
		SELECT u.id::text AS user_id, u.full_name AS user_name, u.username, u.crypto_id, u.email,
		       count(*) FILTER (WHERE d.status = 'approved')::int AS approved_count,
		       COALESCE(SUM(d.credited_amount) FILTER (WHERE d.status = 'approved'), 0)::text AS total_deposited,
		       count(*) FILTER (WHERE d.status = 'pending')::int AS pending_count,
		       COALESCE(SUM(d.amount) FILTER (WHERE d.status = 'pending'), 0)::text AS pending_amount,
		       count(*) FILTER (WHERE d.status = 'rejected')::int AS rejected_count,
		       MAX(d.requested_at) AS last_request_at
		FROM deposits d JOIN users u ON u.id = d.user_id
		WHERE d.asset = $1
		GROUP BY u.id
		ORDER BY COALESCE(SUM(d.credited_amount) FILTER (WHERE d.status = 'approved'), 0) DESC, MAX(d.requested_at) DESC`,
		coinSymbol)
	if err != nil {
		serverError(w, err, "deposits by user")
		return
	}
	st, err := loadDepositSetting(ctx, s.db)
	if err != nil {
		serverError(w, err, "load deposit settings")
		return
	}
	var total string
	var count int
	if err := s.db.QueryRow(ctx, `
		SELECT COALESCE(SUM(credited_amount), 0)::text, count(*)::int
		FROM deposits WHERE asset = $1 AND status = 'approved'`, coinSymbol).Scan(&total, &count); err != nil {
		serverError(w, err, "deposit totals")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"coin_symbol": coinSymbol, "address": st.Address, "open": st.open(),
		"total_deposited": total, "approved_count": count, "users": users,
	})
}

// ---------- exchange deposit screenshots ----------

// handleMyDepositProof serves the screenshot of one of the user's own deposits.
func (s *Server) handleMyDepositProof(w http.ResponseWriter, r *http.Request) {
	s.serveDepositProof(w, r, currentUser(r).ID)
}

// handleAdminDepositProof serves the screenshot of any deposit.
func (s *Server) handleAdminDepositProof(w http.ResponseWriter, r *http.Request) {
	s.serveDepositProof(w, r, "")
}

// serveDepositProof writes the stored image; userID limits it to that user's deposits ("" = any).
func (s *Server) serveDepositProof(w http.ResponseWriter, r *http.Request, userID string) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	var ctype string
	var data []byte
	err := s.db.QueryRow(r.Context(), `
		SELECT p.content_type, p.data FROM deposit_proofs p JOIN deposits d ON d.id = p.deposit_id
		WHERE p.deposit_id = $1 AND ($2 = '' OR d.user_id::text = $2)`, id, userID).Scan(&ctype, &data)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusNotFound, "no screenshot for this deposit")
		return
	}
	if err != nil {
		serverError(w, err, "load proof")
		return
	}
	writeImage(w, ctype, data)
}

// writeImage sends a stored, already-validated image.
func writeImage(w http.ResponseWriter, ctype string, data []byte) {
	h := w.Header()
	h.Set("Content-Type", ctype)
	h.Set("Content-Disposition", "inline")
	h.Set("Cache-Control", "private, no-store")
	h.Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(data)
}
