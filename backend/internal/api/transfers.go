package api

import (
	"context"
	"crypto/hmac"
	"errors"
	"fmt"
	"log"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"

	"makeadeal/internal/mail"
	"makeadeal/internal/security"
)

// ---------- Coin Transfer ----------
//
// A member sends BDX from one of their three balances (Exchange, Earning or
// Monthly Returns) to another active member; the coins arrive in the same
// balance of the receiver. Exchange and Monthly Returns coins can go to anyone;
// Earning coins only to the sender's own downline (either leg, any level).
// Two checks guard every transfer:
//
//   - the transaction password: separate from the login password, set by the
//     member (Profile, or the first time they open Transfer). 5 wrong tries
//     lock transfers for 30 minutes.
//   - a 6-digit code emailed to the member for that exact recipient, amount
//     and balance.
//     It lasts 10 minutes, allows 5 wrong tries and works once.
//
// On success the sender's balance goes down and the receiver's same balance goes up
// in one database transaction, with a ledger row on each side (transfer_out /
// transfer_in) pointing at the coin_transfers row.
//
// Forgot transaction password: the member asks for an emailed code
// (purpose txn_password) and sets a new one with it.

const (
	otpTTL            = 10 * time.Minute
	otpMaxAttempts    = 5
	otpMinGap         = 30 * time.Second
	otpMaxPerHour     = 10
	txnMaxFails       = 5
	txnLockFor        = 30 * time.Minute
	transferMinAmount = "0.01"
	otpPurposeTx      = "transfer"
	otpPurposeTxnPw   = "txn_password"
	notDownlineMsg    = "Earning Balance coins can only be sent to members in your own team, below you on the left or right"
	otpBadCodeMsg     = "that code is wrong or has expired; request a new one"
	otpEmailOffMsg    = "email codes aren't available yet, so transfers are switched off; please contact your admin"
	txnNotSetMsg      = "set your transaction password first (Profile → Transaction password)"
)

// memberName is the display name of users row alias a: "First Last", else full name, else username.
func memberName(a string) string {
	return `COALESCE(NULLIF(btrim(COALESCE(` + a + `.first_name, '') || ' ' || COALESCE(` + a + `.last_name, '')), ''), ` + a + `.full_name, ` + a + `.username, '')`
}

func validateTxnPassword(pw string) string {
	if n := utf8.RuneCountInString(pw); n < 6 || n > 64 {
		return "transaction password must be 6-64 characters"
	}
	if strings.TrimSpace(pw) == "" {
		return "transaction password can't be only spaces"
	}
	return ""
}

func (s *Server) otpHash(userID, purpose, code string) string {
	return security.KeyedHash(append([]byte("email-otp:"), s.cfg.JWTSecret...), purpose+"|"+userID+"|"+code)
}

func cleanCode(c string) string {
	return strings.Map(func(r rune) rune {
		if r == ' ' || r == '-' {
			return -1
		}
		return r
	}, c)
}

func validCode(c string) bool { return len(c) == 6 && strings.Trim(c, "0123456789") == "" }

var errOTPLimited = errors.New("too many codes")

// otpFor is what a code is valid for; checkOTP refuses it for anything else.
type otpFor struct{ recipientID, amount, bucket, address *string }

// issueOTP stores a new code for (user, purpose), retiring older unused ones,
// within the per-account limits.
func (s *Server) issueOTP(ctx context.Context, r *http.Request, userID, purpose string, what otpFor) (string, error) {
	code, err := newResetCode()
	if err != nil {
		return "", err
	}
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return "", err
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `SELECT 1 FROM users WHERE id = $1 FOR NO KEY UPDATE`, userID); err != nil {
		return "", err
	}
	var lastHour int
	var last *time.Time
	if err := tx.QueryRow(ctx, `
		SELECT count(*) FILTER (WHERE created_at > now() - interval '1 hour'), max(created_at)
		FROM email_otps WHERE user_id = $1 AND purpose = $2`, userID, purpose).Scan(&lastHour, &last); err != nil {
		return "", err
	}
	if lastHour >= otpMaxPerHour || (last != nil && time.Since(*last) < otpMinGap) {
		return "", errOTPLimited
	}
	if _, err := tx.Exec(ctx, `UPDATE email_otps SET used_at = now() WHERE user_id = $1 AND purpose = $2 AND used_at IS NULL`, userID, purpose); err != nil {
		return "", err
	}
	if _, err := tx.Exec(ctx, `
		INSERT INTO email_otps (user_id, purpose, code_hash, recipient_id, amount, expires_at, ip, bucket, to_address)
		VALUES ($1, $2, $3, $4, $5::numeric, now() + $6::interval, $7, $8, $9)`,
		userID, purpose, s.otpHash(userID, purpose, code), what.recipientID, what.amount,
		fmt.Sprintf("%d seconds", int(otpTTL.Seconds())), s.clientIP(r), what.bucket, what.address); err != nil {
		return "", err
	}
	return code, tx.Commit(ctx)
}

// checkOTP verifies the newest live code for (user, purpose) inside tx and marks
// it used. On a wrong code it counts the try and commits that alone, returning
// a message for the member. `what` must match what the code was issued for.
func (s *Server) checkOTP(ctx context.Context, tx pgx.Tx, userID, purpose, code string, what otpFor) (msg string, err error) {
	var otpID, hash string
	var attempts int
	var matches bool
	err = tx.QueryRow(ctx, `
		SELECT id::text, code_hash, attempts,
		       (recipient_id IS NOT DISTINCT FROM $3::uuid AND amount IS NOT DISTINCT FROM $4::numeric
		        AND COALESCE(bucket, CASE WHEN purpose = 'transfer' THEN 'exchange' END) IS NOT DISTINCT FROM $5::text
		        AND to_address IS NOT DISTINCT FROM $6::text)
		FROM email_otps
		WHERE user_id = $1 AND purpose = $2 AND used_at IS NULL AND expires_at > now()
		ORDER BY created_at DESC LIMIT 1 FOR UPDATE`, userID, purpose, what.recipientID, what.amount, what.bucket, what.address).
		Scan(&otpID, &hash, &attempts, &matches)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && attempts >= otpMaxAttempts) {
		return otpBadCodeMsg, nil
	}
	if err != nil {
		return "", err
	}
	if !hmac.Equal([]byte(hash), []byte(s.otpHash(userID, purpose, code))) {
		if _, err := tx.Exec(ctx, `
			UPDATE email_otps SET attempts = attempts + 1,
			       used_at = CASE WHEN attempts + 1 >= $2 THEN now() ELSE used_at END
			WHERE id = $1`, otpID, otpMaxAttempts); err != nil {
			return "", err
		}
		if err := tx.Commit(ctx); err != nil {
			return "", err
		}
		switch left := otpMaxAttempts - attempts - 1; {
		case left == 1:
			return "that code is wrong; 1 try left", nil
		case left > 1:
			return fmt.Sprintf("that code is wrong; %d tries left", left), nil
		}
		return otpBadCodeMsg, nil
	}
	if !matches {
		if purpose == otpPurposeWallet {
			return "this code was sent for a different address or amount; request a new code", nil
		}
		return "this code was sent for a different recipient, amount or balance; request a new code", nil
	}
	if _, err := tx.Exec(ctx, `UPDATE email_otps SET used_at = now() WHERE id = $1`, otpID); err != nil {
		return "", err
	}
	return "", nil
}

// errCodeEmailMsg: the code could not be emailed, so it was withdrawn.
const errCodeEmailMsg = "we couldn't send the code email just now. Please try again in a few minutes, or contact your admin if it keeps happening"

// sendCodeNow emails a code and waits for the mail server, so the member is
// told if it failed. On failure the unused code is withdrawn (it doesn't count
// against the request limits) and the error is logged.
func (s *Server) sendCodeNow(ctx context.Context, userID, purpose, to, subject string, msg mail.Message) bool {
	sendCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	err := s.mail.Send(sendCtx, to, subject, msg)
	if err == nil {
		return true
	}
	log.Printf("email to user %s failed (%s): %v", userID, subject, err)
	if _, derr := s.db.Exec(context.Background(), `
		DELETE FROM email_otps WHERE id = (
			SELECT id FROM email_otps WHERE user_id = $1 AND purpose = $2 AND used_at IS NULL
			ORDER BY created_at DESC LIMIT 1)`, userID, purpose); derr != nil {
		log.Printf("withdraw unsent code for user %s: %v", userID, derr)
	}
	return false
}

// sendCodeEmail mails a notice in the background (SMTP can be slow).
func (s *Server) sendCodeEmail(userID, to, subject string, msg mail.Message) {
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
		defer cancel()
		if err := s.mail.Send(ctx, to, subject, msg); err != nil {
			log.Printf("email to user %s failed (%s): %v", userID, subject, err)
		}
	}()
}

// maskEmail shows where a code went without printing the whole address: ja***@gmail.com
func maskEmail(e string) string {
	at := strings.IndexByte(e, '@')
	if at <= 0 {
		return e
	}
	keep := 2
	if at < 3 {
		keep = 1
	}
	return e[:keep] + "***" + e[at:]
}

// ----- Recipients (auto-suggest) -----

type transferRecipient struct {
	ID       string `db:"-" json:"-"`
	Username string `json:"username"`
	Name     string `json:"name"`
}

// handleTransferRecipients: GET /api/transfers/recipients?q=&bucket=  (2+ characters)
// Active members (not the caller) whose username or name matches; at most 8.
// For the Earning Balance, only members of the caller's downline.
func (s *Server) handleTransferRecipients(w http.ResponseWriter, r *http.Request) {
	q := strings.ToLower(strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(r.URL.Query().Get("q")), "@")))
	if utf8.RuneCountInString(q) < 2 {
		writeJSON(w, http.StatusOK, map[string]any{"recipients": []transferRecipient{}})
		return
	}
	if len(q) > 50 {
		q = q[:50]
	}
	like := escapeLike(q)
	with, only := "", ""
	if r.URL.Query().Get("bucket") == bucketEarning {
		with = `WITH RECURSIVE down AS (
			SELECT id FROM users WHERE placement_parent_id = $1
			UNION ALL
			SELECT u.id FROM users u JOIN down ON u.placement_parent_id = down.id
		)`
		only = ` AND u.id IN (SELECT id FROM down)`
	}
	list, err := queryList[transferRecipient](r.Context(), s.db, with+`
		SELECT u.username, `+memberName("u")+` AS name
		FROM users u
		WHERE u.status = 'active' AND u.username IS NOT NULL AND u.id <> $1`+only+`
		  AND (u.username LIKE $2 || '%'
		       OR lower(COALESCE(u.first_name, '')) LIKE $2 || '%'
		       OR lower(COALESCE(u.last_name, '')) LIKE $2 || '%'
		       OR lower(u.full_name) LIKE '%' || $2 || '%')
		ORDER BY (u.username = $3) DESC, (u.username LIKE $2 || '%') DESC, u.username
		LIMIT 8`, currentUser(r).ID, like, q)
	if err != nil {
		serverError(w, err, "transfer recipients")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"recipients": list})
}

// ----- Checks shared by "send code" and "submit" -----

type transferReq struct {
	ToUsername  string `json:"to_username"`
	Amount      string `json:"amount"`
	Bucket      string `json:"bucket,omitempty"` // exchange (default) | earning | returns
	TxnPassword string `json:"txn_password,omitempty"`
	Code        string `json:"code,omitempty"`
}

// prepareTransfer validates the recipient and amount (not the balance) and
// returns the recipient, the normalized amount, or a member-facing error.
func (s *Server) prepareTransfer(ctx context.Context, q dbtx, senderID string, req *transferReq) (*transferRecipient, string, string, error) {
	req.Bucket = strings.TrimSpace(req.Bucket)
	if req.Bucket == "" {
		req.Bucket = bucketExchange
	}
	if bucketColumn(req.Bucket) == "" {
		return nil, "", "choose the balance to send from: exchange, earning or returns", nil
	}
	amount := strings.TrimSpace(req.Amount)
	if !positiveAmount(amount) {
		return nil, "", "enter the number of coins to send (up to 8 decimals)", nil
	}
	var tooSmall bool
	if err := q.QueryRow(ctx, `SELECT $1::numeric < $2::numeric`, amount, transferMinAmount).Scan(&tooSmall); err != nil {
		return nil, "", "", err
	}
	if tooSmall {
		return nil, "", "the smallest transfer is " + transferMinAmount + " " + coinSymbol, nil
	}
	name := normalizeUsername(strings.TrimPrefix(strings.TrimSpace(req.ToUsername), "@"))
	if !usernameRe.MatchString(name) {
		return nil, "", "choose the member to send to", nil
	}
	rc := &transferRecipient{}
	err := q.QueryRow(ctx, `
		SELECT u.id::text, u.username, `+memberName("u")+`
		FROM users u WHERE u.username = $1 AND u.status = 'active'`, name).Scan(&rc.ID, &rc.Username, &rc.Name)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, "", "no active member has the username @" + name, nil
	}
	if err != nil {
		return nil, "", "", err
	}
	if rc.ID == senderID {
		return nil, "", "you can't transfer coins to yourself", nil
	}
	if req.Bucket == bucketEarning {
		below, err := inBinarySubtree(ctx, q, senderID, rc.ID)
		if err != nil {
			return nil, "", "", err
		}
		if !below {
			return nil, "", notDownlineMsg, nil
		}
	}
	var norm string
	if err := q.QueryRow(ctx, `SELECT $1::numeric::text`, amount).Scan(&norm); err != nil {
		return nil, "", "", err
	}
	return rc, trimZeros(norm), "", nil
}

func (s *Server) exchangeBalance(ctx context.Context, q dbtx, userID string) (string, error) {
	return s.bucketBalance(ctx, q, userID, bucketExchange)
}

// bucketBalance is one of the user's three balances (bucket must be valid).
func (s *Server) bucketBalance(ctx context.Context, q dbtx, userID, bucket string) (string, error) {
	var bal string
	err := q.QueryRow(ctx, `
		SELECT COALESCE((SELECT `+bucketColumn(bucket)+` FROM wallets WHERE user_id = $1 AND asset = $2), 0)::text`,
		userID, coinSymbol).Scan(&bal)
	return trimZeros(bal), err
}

// bucketTitle is how a balance is named to members.
func bucketTitle(bucket string) string {
	switch bucket {
	case bucketEarning:
		return "Earning Balance"
	case bucketReturns:
		return "Monthly Returns"
	}
	return "Exchange Balance"
}

func overMsg(bucket, bal string) string {
	return "your " + bucketTitle(bucket) + " is " + bal + " " + coinSymbol + "; you can't send more than that"
}

// ----- Overview: GET /api/transfers -----

type transferRow struct {
	ID            string    `json:"id"`
	Direction     string    `json:"direction"` // out = sent, in = received
	Amount        string    `json:"amount"`
	Bucket        string    `json:"bucket"`
	OtherUsername *string   `json:"other_username"`
	OtherName     string    `json:"other_name"`
	CreatedAt     time.Time `json:"created_at"`
}

func (s *Server) handleMyTransfers(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	me := currentUser(r).ID
	limit, offset := pagination(r)
	list, err := queryList[transferRow](ctx, s.db, `
		SELECT t.id::text AS id, CASE WHEN t.sender_id = $1 THEN 'out' ELSE 'in' END AS direction,
		       t.amount::text AS amount, t.bucket, o.username AS other_username, `+memberName("o")+` AS other_name, t.created_at
		FROM coin_transfers t
		JOIN users o ON o.id = CASE WHEN t.sender_id = $1 THEN t.receiver_id ELSE t.sender_id END
		WHERE t.sender_id = $1 OR t.receiver_id = $1
		ORDER BY t.created_at DESC, t.id LIMIT $2 OFFSET $3`, me, limit, offset)
	if err != nil {
		serverError(w, err, "transfers")
		return
	}
	for i := range list {
		list[i].Amount = trimZeros(list[i].Amount)
	}
	var hasTxn bool
	var lockedUntil *time.Time
	var email string
	if err := s.db.QueryRow(ctx, `
		SELECT txn_password_hash IS NOT NULL, CASE WHEN txn_locked_until > now() THEN txn_locked_until END, email
		FROM users WHERE id = $1`, me).Scan(&hasTxn, &lockedUntil, &email); err != nil {
		serverError(w, err, "transfer settings")
		return
	}
	balances := map[string]string{}
	for _, b := range []string{bucketExchange, bucketEarning, bucketReturns} {
		bal, err := s.bucketBalance(ctx, s.db, me, b)
		if err != nil {
			serverError(w, err, "balance")
			return
		}
		balances[b] = bal
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"transfers": list, "coin_symbol": coinSymbol, "min_amount": transferMinAmount,
		"has_txn_password": hasTxn, "locked_until": lockedUntil,
		"email_codes": s.mail.Enabled(), "email_hint": maskEmail(email),
		"balances": balances, "exchange_balance": balances[bucketExchange],
	})
}

// ----- Send the code: POST /api/transfers/otp -----

func (s *Server) handleTransferOTP(w http.ResponseWriter, r *http.Request) {
	var req transferReq
	if !decodeJSON(w, r, &req) {
		return
	}
	if !s.mail.Enabled() {
		writeError(w, http.StatusServiceUnavailable, otpEmailOffMsg)
		return
	}
	ctx := r.Context()
	me := currentUser(r).ID
	rc, amount, msg, err := s.prepareTransfer(ctx, s.db, me, &req)
	if err != nil {
		serverError(w, err, "prepare transfer")
		return
	}
	if msg != "" {
		writeError(w, http.StatusBadRequest, msg)
		return
	}
	var email string
	var hasTxn bool
	if err := s.db.QueryRow(ctx, `SELECT email, txn_password_hash IS NOT NULL FROM users WHERE id = $1`, me).Scan(&email, &hasTxn); err != nil {
		serverError(w, err, "load user")
		return
	}
	if !hasTxn {
		writeError(w, http.StatusBadRequest, txnNotSetMsg)
		return
	}
	bal, err := s.bucketBalance(ctx, s.db, me, req.Bucket)
	if err != nil {
		serverError(w, err, "balance")
		return
	}
	var short bool
	if err := s.db.QueryRow(ctx, `SELECT $1::numeric > $2::numeric`, amount, bal).Scan(&short); err != nil {
		serverError(w, err, "compare")
		return
	}
	if short {
		writeError(w, http.StatusBadRequest, overMsg(req.Bucket, bal))
		return
	}
	code, err := s.issueOTP(ctx, r, me, otpPurposeTx, otpFor{recipientID: &rc.ID, amount: &amount, bucket: &req.Bucket})
	if errors.Is(err, errOTPLimited) {
		writeError(w, http.StatusTooManyRequests, "please wait a moment before asking for another code")
		return
	}
	if err != nil {
		serverError(w, err, "issue code")
		return
	}
	if !s.sendCodeNow(ctx, me, otpPurposeTx, email, "Your Make A Deal transfer code",
		mail.Message{
			Title:  "Your transfer code",
			Intro:  "Use this code to send " + amount + " " + coinSymbol + " from your " + bucketTitle(req.Bucket) + " to @" + rc.Username + " (" + rc.Name + "):",
			Code:   code,
			Expiry: "It expires in 10 minutes and works only for this transfer.",
			Warning: "If you didn't start this transfer, don't share the code with anyone, change your " +
				"passwords and tell your admin.",
		}) {
		writeError(w, http.StatusBadGateway, errCodeEmailMsg)
		return
	}
	s.audit(ctx, me, "transfer.code_sent", rc.ID, map[string]any{"amount": amount, "to": rc.Username, "bucket": req.Bucket}, s.clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{
		"ok": true, "sent_to": maskEmail(email), "expires_in_minutes": int(otpTTL.Minutes()),
		"recipient": rc, "amount": amount, "bucket": req.Bucket, "balance": bal,
	})
}

// ----- Submit: POST /api/transfers -----

// checkTxnPassword verifies the transaction password, counting wrong tries.
// Returns a member-facing message when it doesn't pass.
func (s *Server) checkTxnPassword(ctx context.Context, userID, pw string) (string, error) {
	var hash *string
	var lockedUntil *time.Time
	var fails int
	if err := s.db.QueryRow(ctx, `
		SELECT txn_password_hash, CASE WHEN txn_locked_until > now() THEN txn_locked_until END, txn_failed
		FROM users WHERE id = $1`, userID).Scan(&hash, &lockedUntil, &fails); err != nil {
		return "", err
	}
	if hash == nil {
		return txnNotSetMsg, nil
	}
	if lockedUntil != nil {
		mins := int(time.Until(*lockedUntil).Minutes()) + 1
		return fmt.Sprintf("too many wrong transaction passwords; transfers are locked for %d more minutes", mins), nil
	}
	if pw != "" && security.VerifyPassword(pw, *hash) {
		if fails > 0 {
			_, err := s.db.Exec(ctx, `UPDATE users SET txn_failed = 0 WHERE id = $1`, userID)
			return "", err
		}
		return "", nil
	}
	var nowFails int
	if err := s.db.QueryRow(ctx, `
		UPDATE users SET txn_failed = CASE WHEN txn_failed + 1 >= $2 THEN 0 ELSE txn_failed + 1 END,
		       txn_locked_until = CASE WHEN txn_failed + 1 >= $2 THEN now() + $3::interval ELSE txn_locked_until END
		WHERE id = $1 RETURNING txn_failed`, userID, txnMaxFails, fmt.Sprintf("%d seconds", int(txnLockFor.Seconds()))).Scan(&nowFails); err != nil {
		return "", err
	}
	if nowFails == 0 {
		return fmt.Sprintf("wrong transaction password; transfers are locked for %d minutes", int(txnLockFor.Minutes())), nil
	}
	left := txnMaxFails - nowFails
	if left == 1 {
		return "wrong transaction password; 1 try left before transfers are locked", nil
	}
	return fmt.Sprintf("wrong transaction password; %d tries left", left), nil
}

func (s *Server) handleCreateTransfer(w http.ResponseWriter, r *http.Request) {
	var req transferReq
	if !decodeJSON(w, r, &req) {
		return
	}
	ctx := r.Context()
	me := currentUser(r).ID
	ip := s.clientIP(r)
	rc, amount, msg, err := s.prepareTransfer(ctx, s.db, me, &req)
	if err != nil {
		serverError(w, err, "prepare transfer")
		return
	}
	if msg != "" {
		writeError(w, http.StatusBadRequest, msg)
		return
	}
	code := cleanCode(req.Code)
	if !validCode(code) {
		writeError(w, http.StatusBadRequest, "enter the 6-digit code we emailed you")
		return
	}
	if msg, err := s.checkTxnPassword(ctx, me, req.TxnPassword); err != nil {
		serverError(w, err, "transaction password")
		return
	} else if msg != "" {
		s.audit(ctx, me, "transfer.bad_txn_password", rc.ID, nil, ip)
		writeError(w, http.StatusBadRequest, msg)
		return
	}

	tx, err := s.db.Begin(ctx)
	if err != nil {
		serverError(w, err, "begin tx")
		return
	}
	defer tx.Rollback(ctx)
	if msg, err := s.checkOTP(ctx, tx, me, otpPurposeTx, code, otpFor{recipientID: &rc.ID, amount: &amount, bucket: &req.Bucket}); err != nil {
		serverError(w, err, "check code")
		return
	} else if msg != "" {
		s.audit(ctx, me, "transfer.bad_code", rc.ID, nil, ip)
		writeError(w, http.StatusBadRequest, msg)
		return
	}
	// Lock both wallets in a fixed order so two members sending to each other
	// at the same moment can't deadlock.
	if _, err := tx.Exec(ctx, `INSERT INTO wallets (user_id, asset) VALUES ($1, $2) ON CONFLICT DO NOTHING`, rc.ID, coinSymbol); err != nil {
		serverError(w, err, "receiver wallet")
		return
	}
	if _, err := tx.Exec(ctx, `
		SELECT 1 FROM wallets WHERE user_id IN ($1, $2) AND asset = $3 ORDER BY user_id FOR UPDATE`,
		me, rc.ID, coinSymbol); err != nil {
		serverError(w, err, "lock wallets")
		return
	}
	ok, err := debitBucket(ctx, tx, me, coinSymbol, req.Bucket, amount)
	if err != nil {
		serverError(w, err, "debit sender")
		return
	}
	if !ok {
		bal, _ := s.bucketBalance(ctx, tx, me, req.Bucket)
		writeError(w, http.StatusBadRequest, overMsg(req.Bucket, bal))
		return
	}
	if err := creditBucket(ctx, tx, rc.ID, coinSymbol, req.Bucket, amount); err != nil {
		serverError(w, err, "credit receiver")
		return
	}
	var transferID string
	var createdAt time.Time
	if err := tx.QueryRow(ctx, `
		INSERT INTO coin_transfers (sender_id, receiver_id, asset, amount, bucket) VALUES ($1, $2, $3, $4::numeric, $5)
		RETURNING id::text, created_at`, me, rc.ID, coinSymbol, amount, req.Bucket).Scan(&transferID, &createdAt); err != nil {
		serverError(w, err, "record transfer")
		return
	}
	var senderUsername, senderName string
	if err := tx.QueryRow(ctx, `SELECT COALESCE(u.username, ''), `+memberName("u")+` FROM users u WHERE u.id = $1`, me).
		Scan(&senderUsername, &senderName); err != nil {
		serverError(w, err, "load sender")
		return
	}
	if err := addLedgerBucket(ctx, tx, me, coinSymbol, req.Bucket, amount, true, "transfer_out", &transferID, "To @"+rc.Username); err != nil {
		serverError(w, err, "ledger sender")
		return
	}
	from := "From " + senderName
	if senderUsername != "" {
		from = "From @" + senderUsername
	}
	if err := addLedgerBucket(ctx, tx, rc.ID, coinSymbol, req.Bucket, amount, false, "transfer_in", &transferID, from); err != nil {
		serverError(w, err, "ledger receiver")
		return
	}
	bal, err := s.bucketBalance(ctx, tx, me, req.Bucket)
	if err != nil {
		serverError(w, err, "balance")
		return
	}
	if err := tx.Commit(ctx); err != nil {
		serverError(w, err, "commit")
		return
	}
	s.audit(ctx, me, "transfer.sent", rc.ID, map[string]any{"transfer_id": transferID, "amount": amount, "to": rc.Username, "bucket": req.Bucket}, ip)
	writeJSON(w, http.StatusCreated, map[string]any{
		"transfer": transferRow{ID: transferID, Direction: "out", Amount: amount, Bucket: req.Bucket, OtherUsername: &rc.Username, OtherName: rc.Name, CreatedAt: createdAt},
		"balance":  bal, "bucket": req.Bucket, "coin_symbol": coinSymbol,
	})
}

// ----- Transaction password: set / change / reset -----

type txnPasswordReq struct {
	LoginPassword      string `json:"login_password,omitempty"` // no longer checked; accepted so older pages still work
	CurrentTxnPassword string `json:"current_txn_password,omitempty"`
	Code               string `json:"code,omitempty"` // emailed reset code, instead of the current one
	NewTxnPassword     string `json:"new_txn_password"`
}

// handleTxnPasswordOTP: POST /api/me/txn-password/otp emails a reset code.
func (s *Server) handleTxnPasswordOTP(w http.ResponseWriter, r *http.Request) {
	if !s.mail.Enabled() {
		writeError(w, http.StatusServiceUnavailable, "email codes aren't available yet; please contact your admin")
		return
	}
	ctx := r.Context()
	me := currentUser(r).ID
	var email string
	if err := s.db.QueryRow(ctx, `SELECT email FROM users WHERE id = $1`, me).Scan(&email); err != nil {
		serverError(w, err, "load user")
		return
	}
	code, err := s.issueOTP(ctx, r, me, otpPurposeTxnPw, otpFor{})
	if errors.Is(err, errOTPLimited) {
		writeError(w, http.StatusTooManyRequests, "please wait a moment before asking for another code")
		return
	}
	if err != nil {
		serverError(w, err, "issue code")
		return
	}
	if !s.sendCodeNow(ctx, me, otpPurposeTxnPw, email, "Your Make A Deal transaction password code",
		mail.Message{
			Title:   "Your transaction password code",
			Intro:   "Use this code to reset your transaction password:",
			Code:    code,
			Expiry:  "It expires in 10 minutes and can be used once.",
			Warning: "If you didn't ask for this, don't share the code with anyone and change your login password.",
		}) {
		writeError(w, http.StatusBadGateway, errCodeEmailMsg)
		return
	}
	s.audit(ctx, me, "txn_password.code_sent", me, nil, s.clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "sent_to": maskEmail(email), "expires_in_minutes": int(otpTTL.Minutes())})
}

// handleSetTxnPassword: POST /api/me/txn-password
// First time: just the new one (the member is signed in, and every transfer
// still needs an emailed code). Later: the current transaction password or an
// emailed code, plus the new one. The login password is not asked for.
func (s *Server) handleSetTxnPassword(w http.ResponseWriter, r *http.Request) {
	var req txnPasswordReq
	if !decodeJSON(w, r, &req) {
		return
	}
	ctx := r.Context()
	me := currentUser(r).ID
	ip := s.clientIP(r)
	if msg := validateTxnPassword(req.NewTxnPassword); msg != "" {
		writeError(w, http.StatusBadRequest, msg)
		return
	}
	var loginHash, txnHash *string
	var email string
	if err := s.db.QueryRow(ctx, `SELECT password_hash, txn_password_hash, email FROM users WHERE id = $1`, me).
		Scan(&loginHash, &txnHash, &email); err != nil {
		serverError(w, err, "load user")
		return
	}
	if loginHash != nil && security.VerifyPassword(req.NewTxnPassword, *loginHash) {
		writeError(w, http.StatusBadRequest, "choose a transaction password that is different from your login password")
		return
	}

	tx, err := s.db.Begin(ctx)
	if err != nil {
		serverError(w, err, "begin tx")
		return
	}
	defer tx.Rollback(ctx)
	if txnHash != nil {
		code := cleanCode(req.Code)
		switch {
		case code != "":
			if !validCode(code) {
				writeError(w, http.StatusBadRequest, "enter the 6-digit code we emailed you")
				return
			}
			if msg, err := s.checkOTP(ctx, tx, me, otpPurposeTxnPw, code, otpFor{}); err != nil {
				serverError(w, err, "check code")
				return
			} else if msg != "" {
				writeError(w, http.StatusBadRequest, msg)
				return
			}
		default:
			if msg, err := s.checkTxnPassword(ctx, me, req.CurrentTxnPassword); err != nil {
				serverError(w, err, "transaction password")
				return
			} else if msg != "" {
				if req.CurrentTxnPassword == "" {
					msg = "enter your current transaction password, or use an emailed code if you forgot it"
				}
				writeError(w, http.StatusBadRequest, msg)
				return
			}
		}
	}
	hash, err := security.HashPassword(req.NewTxnPassword)
	if err != nil {
		serverError(w, err, "hash password")
		return
	}
	if _, err := tx.Exec(ctx, `
		UPDATE users SET txn_password_hash = $2, txn_password_set_at = now(), txn_failed = 0,
		       txn_locked_until = NULL, updated_at = now()
		WHERE id = $1`, me, hash); err != nil {
		serverError(w, err, "save transaction password")
		return
	}
	if err := tx.Commit(ctx); err != nil {
		serverError(w, err, "commit")
		return
	}
	action := "txn_password.set"
	if txnHash != nil {
		action = "txn_password.changed"
		if s.mail.Enabled() {
			s.sendCodeEmail(me, email, "Your Make A Deal transaction password was changed",
				mail.Message{
					Title:   "Your transaction password was changed",
					Intro:   "The transaction password on your Make A Deal account was just changed.",
					Warning: "If this wasn't you, change your login password now and tell your admin.",
				})
		}
	}
	s.audit(ctx, me, action, me, nil, ip)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}
