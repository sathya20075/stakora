package api

import (
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// ---------- Buy & Sell inside Chat ----------
//
// A member posts a Buy or Sell request (quantity and price per coin in USDT).
// Every other member is notified through the Chat badge and can accept or
// ignore it. Accepting sends the owner a first message, which opens a private
// chat between the two; any number of members can accept, each in their own
// chat. The owner closes the request when done; otherwise it expires.
// No coins move here: members settle with Coin Transfer.

const (
	maxOpenTrades = 3 // per member, so the notifications stay useful
	tradeLifeDays = 7
	tradeOpenSQL  = `t.closed_at IS NULL AND t.expires_at > now()`
)

type tradeRow struct {
	ID        string    `db:"id" json:"id"`
	Side      string    `db:"side" json:"side"`
	Asset     string    `db:"asset" json:"asset"`
	Amount    string    `db:"amount" json:"amount"`
	Price     string    `db:"price" json:"price"` // USDT per coin
	Total     string    `db:"total" json:"total"` // USDT
	CreatedAt time.Time `db:"created_at" json:"created_at"`
	ExpiresAt time.Time `db:"expires_at" json:"expires_at"`
}

const tradeCols = `t.id::text AS id, t.side, t.asset, trim_scale(t.amount)::text AS amount, trim_scale(t.price)::text AS price,
	ROUND(t.amount * t.price, 2)::text AS total, t.created_at, t.expires_at`

type openTradeRow struct {
	tradeRow
	Username string `db:"username" json:"username"`
	FullName string `db:"full_name" json:"full_name"`
	Accepted bool   `db:"accepted" json:"accepted"` // by the reader
}

type myTradeRow struct {
	tradeRow
	Status     string   `db:"status" json:"status"`           // open | closed | expired
	AcceptedBy []string `db:"accepted_by" json:"accepted_by"` // usernames, first to accept first
}

// handleTrades: GET /api/trades. Open requests of other members (without the
// ones the reader ignored) and the reader's own. Clears the "new" badge.
func (s *Server) handleTrades(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	me := currentUser(r).ID
	open, err := queryList[openTradeRow](ctx, s.db, `
		SELECT `+tradeCols+`, u.username, u.full_name, COALESCE(tr.response = 'accepted', false) AS accepted
		FROM trade_requests t
		JOIN users u ON u.id = t.user_id AND u.status = 'active' AND u.username IS NOT NULL
		LEFT JOIN trade_responses tr ON tr.trade_id = t.id AND tr.user_id = $1
		WHERE t.user_id <> $1 AND `+tradeOpenSQL+` AND tr.response IS DISTINCT FROM 'ignored'
		ORDER BY t.created_at DESC LIMIT 100`, me)
	if err != nil {
		serverError(w, err, "open trades")
		return
	}
	mine, err := queryList[myTradeRow](ctx, s.db, `
		SELECT `+tradeCols+`,
		       CASE WHEN t.closed_at IS NOT NULL THEN 'closed' WHEN t.expires_at <= now() THEN 'expired' ELSE 'open' END AS status,
		       ARRAY(SELECT u.username FROM trade_responses tr JOIN users u ON u.id = tr.user_id
		             WHERE tr.trade_id = t.id AND tr.response = 'accepted' AND u.username IS NOT NULL ORDER BY tr.created_at) AS accepted_by
		FROM trade_requests t WHERE t.user_id = $1 ORDER BY t.created_at DESC LIMIT 20`, me)
	if err != nil {
		serverError(w, err, "my trades")
		return
	}
	if _, err := s.db.Exec(ctx, `INSERT INTO trade_reads (user_id, last_read_at) VALUES ($1, now())
		ON CONFLICT (user_id) DO UPDATE SET last_read_at = now()`, me); err != nil {
		serverError(w, err, "mark trades read")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"open": open, "mine": mine, "coin_symbol": coinSymbol, "price_currency": quoteCurrency,
		"max_open": maxOpenTrades, "life_days": tradeLifeDays,
	})
}

type createTradeReq struct {
	Side   string `json:"side"`
	Amount string `json:"amount"`
	Price  string `json:"price"`
}

// handleCreateTrade: POST /api/trades.
func (s *Server) handleCreateTrade(w http.ResponseWriter, r *http.Request) {
	var req createTradeReq
	if !decodeJSON(w, r, &req) {
		return
	}
	req.Amount, req.Price = strings.TrimSpace(req.Amount), strings.TrimSpace(req.Price)
	switch {
	case req.Side != "buy" && req.Side != "sell":
		writeError(w, http.StatusBadRequest, "side must be buy or sell")
		return
	case !positiveAmount(req.Amount) || len(req.Amount) > 18:
		writeError(w, http.StatusBadRequest, "enter how many "+coinSymbol+", above 0 with up to 8 decimals")
		return
	case !positiveAmount(req.Price) || len(req.Price) > 18:
		writeError(w, http.StatusBadRequest, "enter the price per "+coinSymbol+" in "+quoteCurrency+", above 0")
		return
	}
	if !s.requireOwnUsername(w, r) {
		return
	}
	ctx := r.Context()
	me := currentUser(r).ID
	tx, err := s.db.Begin(ctx)
	if err != nil {
		serverError(w, err, "begin tx")
		return
	}
	defer tx.Rollback(ctx)
	// Serialise this member so the limits cannot be raced.
	if _, err := tx.Exec(ctx, `SELECT 1 FROM users WHERE id = $1 FOR UPDATE`, me); err != nil {
		serverError(w, err, "lock user")
		return
	}
	var open, today int
	if err := tx.QueryRow(ctx, `
		SELECT (count(*) FILTER (WHERE `+tradeOpenSQL+`))::int, (count(*) FILTER (WHERE t.created_at > now() - interval '1 day'))::int
		FROM trade_requests t WHERE t.user_id = $1`, me).Scan(&open, &today); err != nil {
		serverError(w, err, "count trades")
		return
	}
	if open >= maxOpenTrades {
		writeError(w, http.StatusConflict, "you already have "+strconv.Itoa(maxOpenTrades)+" open requests; close one first")
		return
	}
	if today >= 10 {
		writeError(w, http.StatusTooManyRequests, "you can post up to 10 requests a day; please try again tomorrow")
		return
	}
	var id string
	if err := tx.QueryRow(ctx, `
		INSERT INTO trade_requests (user_id, side, asset, amount, price, expires_at)
		VALUES ($1, $2, $3, $4::numeric, $5::numeric, now() + make_interval(days => $6)) RETURNING id::text`,
		me, req.Side, coinSymbol, req.Amount, req.Price, tradeLifeDays).Scan(&id); err != nil {
		serverError(w, err, "create trade")
		return
	}
	if err := tx.Commit(ctx); err != nil {
		serverError(w, err, "commit")
		return
	}
	s.audit(ctx, me, "trade.create", id, req, s.clientIP(r))
	writeJSON(w, http.StatusCreated, map[string]string{"id": id})
}

// handleAcceptTrade: POST /api/trades/{id}/accept. Opens the private chat with
// the owner; accepting again just returns it.
func (s *Server) handleAcceptTrade(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok || !s.requireOwnUsername(w, r) {
		return
	}
	ctx := r.Context()
	me := currentUser(r).ID
	tx, err := s.db.Begin(ctx)
	if err != nil {
		serverError(w, err, "begin tx")
		return
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `SELECT 1 FROM users WHERE id = $1 FOR UPDATE`, me); err != nil {
		serverError(w, err, "lock user")
		return
	}
	var t tradeRow
	var owner, username string
	var open, accepted bool
	err = tx.QueryRow(ctx, `
		SELECT `+tradeCols+`, t.user_id::text, u.username, `+tradeOpenSQL+`,
		       EXISTS (SELECT 1 FROM trade_responses tr WHERE tr.trade_id = t.id AND tr.user_id = $2 AND tr.response = 'accepted')
		FROM trade_requests t JOIN users u ON u.id = t.user_id AND u.status = 'active' AND u.username IS NOT NULL
		WHERE t.id = $1 FOR SHARE OF t`, id, me).
		Scan(&t.ID, &t.Side, &t.Asset, &t.Amount, &t.Price, &t.Total, &t.CreatedAt, &t.ExpiresAt, &owner, &username, &open, &accepted)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusNotFound, "request not found")
		return
	}
	if err != nil {
		serverError(w, err, "load trade")
		return
	}
	switch {
	case owner == me:
		writeError(w, http.StatusBadRequest, "this is your own request")
		return
	case accepted:
		writeJSON(w, http.StatusOK, map[string]string{"username": username})
		return
	case !open:
		writeError(w, http.StatusConflict, "this request is no longer open")
		return
	}
	var recent int
	if err := tx.QueryRow(ctx, `SELECT count(*) FROM chat_messages WHERE sender_id = $1 AND created_at > now() - interval '1 minute'`, me).Scan(&recent); err != nil {
		serverError(w, err, "rate check")
		return
	}
	if recent >= maxMessagesPerMinute {
		writeError(w, http.StatusTooManyRequests, "you are sending messages too quickly; please wait a moment")
		return
	}
	if _, err := tx.Exec(ctx, `
		INSERT INTO trade_responses (trade_id, user_id, response) VALUES ($1, $2, 'accepted')
		ON CONFLICT (trade_id, user_id) DO UPDATE SET response = 'accepted', created_at = now()`, id, me); err != nil {
		serverError(w, err, "accept trade")
		return
	}
	body := "Hi! I accept your " + t.Side + " request: " + t.Amount + " " + t.Asset + " at " + t.Price + " " + quoteCurrency +
		" each (" + t.Total + " " + quoteCurrency + " in total)."
	if _, err := tx.Exec(ctx, `INSERT INTO chat_messages (sender_id, recipient_id, body) VALUES ($1, $2, $3)`, me, owner, body); err != nil {
		serverError(w, err, "open chat")
		return
	}
	if err := tx.Commit(ctx); err != nil {
		serverError(w, err, "commit")
		return
	}
	s.audit(ctx, me, "trade.accept", id, nil, s.clientIP(r))
	writeJSON(w, http.StatusOK, map[string]string{"username": username})
}

// handleIgnoreTrade: POST /api/trades/{id}/ignore hides the request from this member only.
func (s *Server) handleIgnoreTrade(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	tag, err := s.db.Exec(r.Context(), `
		INSERT INTO trade_responses (trade_id, user_id, response)
		SELECT t.id, $2, 'ignored' FROM trade_requests t WHERE t.id = $1 AND t.user_id <> $2
		ON CONFLICT (trade_id, user_id) DO UPDATE SET response = trade_responses.response`, id, currentUser(r).ID)
	if err != nil {
		serverError(w, err, "ignore trade")
		return
	}
	if tag.RowsAffected() == 0 {
		writeError(w, http.StatusNotFound, "request not found")
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// handleCloseTrade: POST /api/trades/{id}/close, by its owner. Chats stay open.
func (s *Server) handleCloseTrade(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	me := currentUser(r).ID
	tag, err := s.db.Exec(r.Context(), `UPDATE trade_requests t SET closed_at = now() WHERE t.id = $1 AND t.user_id = $2 AND `+tradeOpenSQL, id, me)
	if err != nil {
		serverError(w, err, "close trade")
		return
	}
	if tag.RowsAffected() == 0 {
		writeError(w, http.StatusNotFound, "no open request of yours was found")
		return
	}
	s.audit(r.Context(), me, "trade.close", id, nil, s.clientIP(r))
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}
