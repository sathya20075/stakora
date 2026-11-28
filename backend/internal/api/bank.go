package api

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"xcrypto/internal/cashfree"
	"xcrypto/internal/security"
)

const (
	maxBankAccounts       = 5
	maxBankAddsPerDay     = 10
	bankVerifyCallTimeout = 25 * time.Second
)

const bankCols = `b.id::text AS id, b.holder_name, 'XXXX' || b.account_last4 AS account_masked, b.ifsc,
	b.bank_name, b.name_at_bank, b.status, b.name_match_result, b.failure_reason,
	b.is_primary, b.created_at, b.verified_at`

type bankRow struct {
	ID              string     `db:"id" json:"id"`
	HolderName      string     `db:"holder_name" json:"holder_name"`
	AccountMasked   string     `db:"account_masked" json:"account_masked"`
	IFSC            string     `db:"ifsc" json:"ifsc"`
	BankName        *string    `db:"bank_name" json:"bank_name"`
	NameAtBank      *string    `db:"name_at_bank" json:"name_at_bank"`
	Status          string     `db:"status" json:"status"`
	NameMatchResult *string    `db:"name_match_result" json:"name_match_result"`
	FailureReason   *string    `db:"failure_reason" json:"failure_reason"`
	IsPrimary       bool       `db:"is_primary" json:"is_primary"`
	CreatedAt       time.Time  `db:"created_at" json:"created_at"`
	VerifiedAt      *time.Time `db:"verified_at" json:"verified_at"`
}

func (s *Server) userBankAccounts(ctx context.Context, userID string) ([]bankRow, error) {
	return queryList[bankRow](ctx, s.db,
		`SELECT `+bankCols+` FROM bank_accounts b WHERE b.user_id = $1 ORDER BY b.is_primary DESC, b.created_at DESC`, userID)
}

func (s *Server) handleListBankAccounts(w http.ResponseWriter, r *http.Request) {
	list, err := s.userBankAccounts(r.Context(), currentUser(r).ID)
	if err != nil {
		serverError(w, err, "list bank accounts")
		return
	}
	writeJSON(w, http.StatusOK, list)
}

type addBankReq struct {
	HolderName    string `json:"holder_name"`
	AccountNumber string `json:"account_number"`
	IFSC          string `json:"ifsc"`
	Phone         string `json:"phone"`
}

func (s *Server) handleAddBankAccount(w http.ResponseWriter, r *http.Request) {
	var req addBankReq
	if !decodeJSON(w, r, &req) {
		return
	}
	req.HolderName = strings.TrimSpace(req.HolderName)
	req.AccountNumber = strings.ReplaceAll(strings.TrimSpace(req.AccountNumber), " ", "")
	req.IFSC = strings.ToUpper(strings.TrimSpace(req.IFSC))
	req.Phone = strings.TrimSpace(req.Phone)

	switch {
	case !validName(req.HolderName):
		writeError(w, http.StatusBadRequest, "account holder name must be 2-100 characters")
		return
	case !acctRe.MatchString(req.AccountNumber):
		writeError(w, http.StatusBadRequest, "account number must be 9-18 digits")
		return
	case !ifscRe.MatchString(req.IFSC):
		writeError(w, http.StatusBadRequest, "invalid IFSC code (format: ABCD0123456)")
		return
	case req.Phone != "" && !inMobRe.MatchString(req.Phone):
		writeError(w, http.StatusBadRequest, "phone must be a 10-digit Indian mobile number")
		return
	}

	ctx := r.Context()
	userID := currentUser(r).ID

	var total, recent int
	if err := s.db.QueryRow(ctx, `
		SELECT count(*), count(*) FILTER (WHERE created_at > now() - interval '24 hours')
		FROM bank_accounts WHERE user_id = $1`, userID).Scan(&total, &recent); err != nil {
		serverError(w, err, "count bank accounts")
		return
	}
	if total >= maxBankAccounts {
		writeError(w, http.StatusBadRequest, "you can link at most 5 bank accounts; remove one first")
		return
	}
	if recent >= maxBankAddsPerDay {
		writeError(w, http.StatusTooManyRequests, "too many bank account attempts today")
		return
	}
	if req.Phone == "" {
		var p *string
		_ = s.db.QueryRow(ctx, `SELECT phone FROM users WHERE id = $1`, userID).Scan(&p)
		if p != nil {
			req.Phone = indianMobile(*p) // profile phones are E.164; Cashfree wants the 10-digit number
		}
	}

	acctHash := security.KeyedHash(s.hashKey, req.AccountNumber+"|"+req.IFSC)
	// One bank account belongs to one user: refuse early (before paying for a
	// penny-drop) if it is already verified on a different account.
	var takenElsewhere bool
	if err := s.db.QueryRow(ctx,
		`SELECT EXISTS (SELECT 1 FROM bank_accounts WHERE account_hash = $1 AND status = 'verified' AND user_id <> $2)`,
		acctHash, userID).Scan(&takenElsewhere); err != nil {
		serverError(w, err, "check bank account")
		return
	}
	if takenElsewhere {
		s.audit(ctx, userID, "bank.add_duplicate_rejected", userID, map[string]string{"ifsc": req.IFSC}, s.clientIP(r))
		writeError(w, http.StatusConflict, errBankTakenMsg)
		return
	}

	enc, err := security.Encrypt(s.cfg.EncryptionKey, []byte(req.AccountNumber))
	if err != nil {
		serverError(w, err, "encrypt account")
		return
	}
	var id string
	err = s.db.QueryRow(ctx, `
		INSERT INTO bank_accounts (user_id, holder_name, account_number_enc, account_last4, account_hash, ifsc, phone)
		VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id::text`,
		userID, req.HolderName, enc, req.AccountNumber[len(req.AccountNumber)-4:],
		acctHash, req.IFSC, nullIfEmpty(req.Phone)).Scan(&id)
	if isUniqueViolation(err) {
		writeError(w, http.StatusConflict, "this bank account is already linked")
		return
	}
	if err != nil {
		serverError(w, err, "insert bank account")
		return
	}
	s.audit(ctx, userID, "bank.add", id, map[string]string{"ifsc": req.IFSC}, s.clientIP(r))

	s.respondAfterVerify(w, r, userID, id, req.AccountNumber, req.IFSC, req.HolderName, req.Phone, http.StatusCreated)
}

func (s *Server) handleReverifyBankAccount(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	userID := currentUser(r).ID

	var enc []byte
	var ifsc, holder, status string
	var phone *string
	err := s.db.QueryRow(ctx, `
		SELECT account_number_enc, ifsc, holder_name, phone, status
		FROM bank_accounts WHERE id = $1 AND user_id = $2`, id, userID).
		Scan(&enc, &ifsc, &holder, &phone, &status)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusNotFound, "bank account not found")
		return
	}
	if err != nil {
		serverError(w, err, "load bank account")
		return
	}
	if status == "verified" {
		writeError(w, http.StatusBadRequest, "account is already verified")
		return
	}
	acct, err := security.Decrypt(s.cfg.EncryptionKey, enc)
	if err != nil {
		serverError(w, err, "decrypt account")
		return
	}
	p := ""
	if phone != nil {
		p = *phone
	}
	s.respondAfterVerify(w, r, userID, id, string(acct), ifsc, holder, p, http.StatusOK)
}

func (s *Server) respondAfterVerify(w http.ResponseWriter, r *http.Request, userID, id, acct, ifsc, holder, phone string, okStatus int) {
	ctx := r.Context()
	verr := s.verifyBankAccount(ctx, userID, id, acct, ifsc, holder, phone)

	var row bankRow
	list, err := queryList[bankRow](ctx, s.db, `SELECT `+bankCols+` FROM bank_accounts b WHERE b.id = $1`, id)
	if err != nil || len(list) == 0 {
		serverError(w, err, "reload bank account")
		return
	}
	row = list[0]
	if verr != nil {
		writeJSON(w, http.StatusBadGateway, map[string]any{
			"error":   "bank verification service is temporarily unavailable; please retry shortly",
			"account": row,
		})
		return
	}
	s.audit(ctx, userID, "bank.verify", id, map[string]string{"status": row.Status}, s.clientIP(r))
	writeJSON(w, okStatus, row)
}

const errBankTakenMsg = "This bank account is already verified on another Stakora account"

var goodNameMatch = map[string]bool{
	"DIRECT_MATCH":           true,
	"GOOD_PARTIAL_MATCH":     true,
	"MODERATE_PARTIAL_MATCH": true,
}

// verifyBankAccount runs Cashfree penny-drop verification and persists the outcome.
// A non-nil error means the provider was unreachable and the account stays "pending".
func (s *Server) verifyBankAccount(ctx context.Context, userID, id, acct, ifsc, holder, phone string) error {
	cctx, cancel := context.WithTimeout(ctx, bankVerifyCallTimeout)
	defer cancel()

	res, err := s.cf.VerifyBankAccount(cctx, cashfree.BankVerifyRequest{
		BankAccount: acct, IFSC: ifsc, Name: holder, Phone: phone,
	})
	if err != nil {
		var apiErr *cashfree.APIError
		if errors.As(err, &apiErr) && apiErr.IsInputError() {
			msg := apiErr.Message
			if len(msg) > 200 {
				msg = msg[:200]
			}
			_, dbErr := s.db.Exec(ctx,
				`UPDATE bank_accounts SET status = 'failed', failure_reason = $3 WHERE id = $1 AND user_id = $2`,
				id, userID, msg)
			return dbErr
		}
		slog.Error("cashfree verification failed", "err", err, "bank_account_id", id)
		return err
	}

	status, reason := "failed", ""
	switch {
	case res.AccountStatus == "VALID" && goodNameMatch[res.NameMatchResult]:
		status = "verified"
	case res.AccountStatus == "VALID":
		reason = "Name registered with the bank does not match the account holder name"
	default:
		reason = humanizeCode(res.AccountStatusCode)
	}

	_, err = s.db.Exec(ctx, `
		UPDATE bank_accounts SET
		  status = $3::text,
		  bank_name = NULLIF($4::text, ''),
		  name_at_bank = NULLIF($5::text, ''),
		  cf_reference_id = NULLIF($6::text, ''),
		  name_match_result = NULLIF($7::text, ''),
		  failure_reason = NULLIF($8::text, ''),
		  verified_at = CASE WHEN $3::text = 'verified' THEN now() END
		WHERE id = $1 AND user_id = $2`,
		id, userID, status, res.BankName, res.NameAtBank, res.Reference(), res.NameMatchResult, reason)
	if isUniqueViolationOn(err, "bank_accounts_verified_hash_key") {
		// Another user verified this same account first (race with the pre-check).
		_, err = s.db.Exec(ctx,
			`UPDATE bank_accounts SET status = 'failed', failure_reason = $3 WHERE id = $1 AND user_id = $2`,
			id, userID, errBankTakenMsg)
		return err
	}
	if err != nil {
		return err
	}
	if status == "verified" {
		_, err = s.db.Exec(ctx, `
			UPDATE bank_accounts SET is_primary = true
			WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM bank_accounts WHERE user_id = $2 AND is_primary)`, id, userID)
	}
	return err
}

func humanizeCode(code string) string {
	if code == "" {
		return "Bank account could not be verified"
	}
	return strings.ReplaceAll(strings.TrimSuffix(code, "_FAIL"), "_", " ")
}

func (s *Server) handleSetPrimaryBankAccount(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	userID := currentUser(r).ID
	tx, err := s.db.Begin(ctx)
	if err != nil {
		serverError(w, err, "begin tx")
		return
	}
	defer tx.Rollback(ctx)

	var exists bool
	if err := tx.QueryRow(ctx,
		`SELECT EXISTS (SELECT 1 FROM bank_accounts WHERE id = $1 AND user_id = $2 AND status = 'verified')`,
		id, userID).Scan(&exists); err != nil {
		serverError(w, err, "check account")
		return
	}
	if !exists {
		writeError(w, http.StatusBadRequest, "only verified accounts can be made primary")
		return
	}
	if _, err := tx.Exec(ctx, `UPDATE bank_accounts SET is_primary = (id = $1) WHERE user_id = $2`, id, userID); err != nil {
		serverError(w, err, "set primary")
		return
	}
	if err := tx.Commit(ctx); err != nil {
		serverError(w, err, "commit")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleDeleteBankAccount(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	userID := currentUser(r).ID
	tag, err := s.db.Exec(ctx, `DELETE FROM bank_accounts WHERE id = $1 AND user_id = $2`, id, userID)
	if err != nil {
		serverError(w, err, "delete bank account")
		return
	}
	if tag.RowsAffected() == 0 {
		writeError(w, http.StatusNotFound, "bank account not found")
		return
	}
	s.audit(ctx, userID, "bank.delete", id, nil, s.clientIP(r))
	w.WriteHeader(http.StatusNoContent)
}
