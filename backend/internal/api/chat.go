package api

import (
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
)

// ---------- Internal chat ----------
//
// Direct messages: any signed-in user with a username can message another
// active user by username. Text (up to 1,000 characters) and/or one image.
// Conversations are private to the two people in them. Either can report the
// conversation; admins can then read that conversation only (each view is
// audit-logged) and close the report.
//
// Announcements: the global Make A Deal channel. Only the Super Admin posts;
// every user can read it.

const (
	maxMessageChars      = 1000
	maxAnnouncementChars = 2000
	maxMessagesPerMinute = 20
	chatPageSize         = 50
	maxChatBodySize      = maxExchangeBodySize // text plus one base64 image
)

type chatPeer struct {
	ID       string `json:"-"`
	Username string `json:"username"`
	FullName string `json:"full_name"`
	Role     string `json:"role"`
	Status   string `json:"-"`
}

// loadPeer finds an active user by username (case-insensitive).
func (s *Server) loadPeer(w http.ResponseWriter, r *http.Request) (*chatPeer, bool) {
	name := normalizeUsername(r.PathValue("username"))
	if !usernameRe.MatchString(name) {
		writeError(w, http.StatusNotFound, "no user with that username")
		return nil, false
	}
	var p chatPeer
	err := s.db.QueryRow(r.Context(), `SELECT id::text, username, full_name, role, status FROM users WHERE username = $1`, name).
		Scan(&p.ID, &p.Username, &p.FullName, &p.Role, &p.Status)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && p.Status != "active") {
		writeError(w, http.StatusNotFound, "no user with that username")
		return nil, false
	}
	if err != nil {
		serverError(w, err, "load chat user")
		return nil, false
	}
	if p.ID == currentUser(r).ID {
		writeError(w, http.StatusBadRequest, "you cannot message yourself")
		return nil, false
	}
	return &p, true
}

// requireOwnUsername: chatting needs a username so the other side can reply.
func (s *Server) requireOwnUsername(w http.ResponseWriter, r *http.Request) bool {
	var u *string
	if err := s.db.QueryRow(r.Context(), `SELECT username FROM users WHERE id = $1`, currentUser(r).ID).Scan(&u); err != nil {
		serverError(w, err, "load user")
		return false
	}
	if u == nil {
		writeError(w, http.StatusBadRequest, "set a username in your profile before using chat")
		return false
	}
	return true
}

// beforeParam reads ?before=<RFC3339 time> for paging back through history.
func beforeParam(w http.ResponseWriter, r *http.Request) (*time.Time, bool) {
	v := r.URL.Query().Get("before")
	if v == "" {
		return nil, true
	}
	t, err := time.Parse(time.RFC3339Nano, v)
	if err != nil {
		writeError(w, http.StatusBadRequest, "before must be an RFC 3339 time")
		return nil, false
	}
	return &t, true
}

// announcementsFromSQL is the moment from which user $1 sees announcements: when
// their account was created, so new members don't get older ones. The Super
// Admin, who posts and deletes them, sees all.
const announcementsFromSQL = `(SELECT CASE WHEN role = '` + roleSuperAdmin + `' THEN '-infinity'::timestamptz ELSE created_at END FROM users WHERE id = $1)`

// ---------- summary & conversation list ----------

// handleChatSummary: unread counts for the sidebar badge.
func (s *Server) handleChatSummary(w http.ResponseWriter, r *http.Request) {
	me := currentUser(r).ID
	var msgs, ann, trades int
	err := s.db.QueryRow(r.Context(), `
		SELECT (SELECT count(*) FROM chat_messages WHERE recipient_id = $1 AND read_at IS NULL)::int,
		       (SELECT count(*) FROM announcements a WHERE a.created_at >= `+announcementsFromSQL+` AND a.created_at >
		            COALESCE((SELECT last_read_at FROM announcement_reads WHERE user_id = $1), '-infinity'))::int,
		       (SELECT count(*) FROM trade_requests t JOIN users u ON u.id = t.user_id AND u.status = 'active'
		        WHERE t.user_id <> $1 AND `+tradeOpenSQL+`
		          AND t.created_at > COALESCE((SELECT last_read_at FROM trade_reads WHERE user_id = $1), '-infinity')
		          AND NOT EXISTS (SELECT 1 FROM trade_responses tr WHERE tr.trade_id = t.id AND tr.user_id = $1))::int`, me).Scan(&msgs, &ann, &trades)
	if err != nil {
		serverError(w, err, "chat summary")
		return
	}
	writeJSON(w, http.StatusOK, map[string]int{"unread_messages": msgs, "unread_announcements": ann, "new_trades": trades})
}

type conversationRow struct {
	Username     *string   `db:"username" json:"username"`
	FullName     string    `db:"full_name" json:"full_name"`
	Role         string    `db:"role" json:"role"`
	Active       bool      `db:"active" json:"active"`
	LastBody     *string   `db:"last_body" json:"last_body"`
	LastHasImage bool      `db:"last_has_image" json:"last_has_image"`
	LastAt       time.Time `db:"last_at" json:"last_at"`
	LastFromMe   bool      `db:"last_from_me" json:"last_from_me"`
	Unread       int       `db:"unread" json:"unread"`
}

// handleChatConversations lists everyone the user has exchanged messages with, newest first.
func (s *Server) handleChatConversations(w http.ResponseWriter, r *http.Request) {
	me := currentUser(r).ID
	list, err := queryList[conversationRow](r.Context(), s.db, `
		WITH last AS (
			SELECT DISTINCT ON (peer) peer, body, has_image, created_at, sender_id = $1 AS from_me
			FROM (SELECT CASE WHEN sender_id = $1 THEN recipient_id ELSE sender_id END AS peer, *
			      FROM chat_messages WHERE sender_id = $1 OR recipient_id = $1) m
			ORDER BY peer, created_at DESC
		)
		SELECT u.username, u.full_name, u.role, u.status = 'active' AS active,
		       last.body AS last_body, last.has_image AS last_has_image, last.created_at AS last_at, last.from_me AS last_from_me,
		       (SELECT count(*) FROM chat_messages c WHERE c.sender_id = u.id AND c.recipient_id = $1 AND c.read_at IS NULL)::int AS unread
		FROM last JOIN users u ON u.id = last.peer
		ORDER BY last.created_at DESC LIMIT 200`, me)
	if err != nil {
		serverError(w, err, "chat conversations")
		return
	}
	writeJSON(w, http.StatusOK, list)
}

// ---------- direct messages ----------

type chatMessageRow struct {
	ID        string     `db:"id" json:"id"`
	FromMe    bool       `db:"from_me" json:"from_me"`
	Body      *string    `db:"body" json:"body"`
	HasImage  bool       `db:"has_image" json:"has_image"`
	CreatedAt time.Time  `db:"created_at" json:"created_at"`
	ReadAt    *time.Time `db:"read_at" json:"read_at"`
}

const pairWhere = `LEAST(sender_id, recipient_id) = LEAST($1::uuid, $2::uuid) AND GREATEST(sender_id, recipient_id) = GREATEST($1::uuid, $2::uuid)`

// handleChatMessages returns the conversation with {username} (newest page,
// or older with ?before=) and marks their messages to the user as read.
func (s *Server) handleChatMessages(w http.ResponseWriter, r *http.Request) {
	peer, ok := s.loadPeer(w, r)
	if !ok {
		return
	}
	before, ok := beforeParam(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	me := currentUser(r).ID
	list, err := queryList[chatMessageRow](ctx, s.db, `
		SELECT id::text AS id, sender_id = $1 AS from_me, body, has_image, created_at, read_at
		FROM chat_messages WHERE `+pairWhere+` AND ($3::timestamptz IS NULL OR created_at < $3)
		ORDER BY created_at DESC LIMIT $4`, me, peer.ID, before, chatPageSize)
	if err != nil {
		serverError(w, err, "chat messages")
		return
	}
	// Oldest first for display.
	for i, j := 0, len(list)-1; i < j; i, j = i+1, j-1 {
		list[i], list[j] = list[j], list[i]
	}
	if before == nil {
		if _, err := s.db.Exec(ctx, `UPDATE chat_messages SET read_at = now()
			WHERE sender_id = $1 AND recipient_id = $2 AND read_at IS NULL`, peer.ID, me); err != nil {
			serverError(w, err, "mark read")
			return
		}
	}
	var reported bool
	if err := s.db.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM chat_reports WHERE reporter_id = $1 AND reported_id = $2 AND status = 'open')`,
		me, peer.ID).Scan(&reported); err != nil {
		serverError(w, err, "report state")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"user": peer, "messages": list, "has_more": len(list) == chatPageSize, "reported": reported,
	})
}

type sendMessageReq struct {
	Body  string `json:"body"`
	Image string `json:"image"` // optional data URL / base64
}

// handleChatSend sends a message to {username}.
func (s *Server) handleChatSend(w http.ResponseWriter, r *http.Request) {
	var req sendMessageReq
	if !decodeJSONLimit(w, r, &req, maxChatBodySize) {
		return
	}
	if !s.requireOwnUsername(w, r) {
		return
	}
	peer, ok := s.loadPeer(w, r)
	if !ok {
		return
	}
	body := strings.TrimSpace(req.Body)
	if utf8.RuneCountInString(body) > maxMessageChars {
		writeError(w, http.StatusBadRequest, "a message can be at most "+strconv.Itoa(maxMessageChars)+" characters")
		return
	}
	var img []byte
	var ctype string
	if strings.TrimSpace(req.Image) != "" {
		var problem string
		if img, ctype, problem = decodeImage(req.Image, "image"); problem != "" {
			writeError(w, http.StatusBadRequest, problem)
			return
		}
	}
	if body == "" && img == nil {
		writeError(w, http.StatusBadRequest, "write a message or attach an image")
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
	// Serialise this sender so the rate limit cannot be raced.
	if _, err := tx.Exec(ctx, `SELECT 1 FROM users WHERE id = $1 FOR UPDATE`, me); err != nil {
		serverError(w, err, "lock user")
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
	var m chatMessageRow
	err = tx.QueryRow(ctx, `
		INSERT INTO chat_messages (sender_id, recipient_id, body, has_image) VALUES ($1, $2, $3, $4)
		RETURNING id::text, true, body, has_image, created_at, read_at`, me, peer.ID, nullIfEmpty(body), img != nil).
		Scan(&m.ID, &m.FromMe, &m.Body, &m.HasImage, &m.CreatedAt, &m.ReadAt)
	if err != nil {
		serverError(w, err, "send message")
		return
	}
	if img != nil {
		if _, err := tx.Exec(ctx, `INSERT INTO chat_images (message_id, content_type, size_bytes, data) VALUES ($1, $2, $3, $4)`,
			m.ID, ctype, len(img), img); err != nil {
			serverError(w, err, "save image")
			return
		}
	}
	if err := tx.Commit(ctx); err != nil {
		serverError(w, err, "commit")
		return
	}
	writeJSON(w, http.StatusCreated, m)
}

// handleChatImage serves a message image to the two people in the conversation.
func (s *Server) handleChatImage(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	me := currentUser(r).ID
	var ctype string
	var data []byte
	err := s.db.QueryRow(r.Context(), `
		SELECT i.content_type, i.data FROM chat_images i JOIN chat_messages m ON m.id = i.message_id
		WHERE m.id = $1 AND (m.sender_id = $2 OR m.recipient_id = $2)`, id, me).Scan(&ctype, &data)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusNotFound, "image not found")
		return
	}
	if err != nil {
		serverError(w, err, "load image")
		return
	}
	writeImage(w, ctype, data)
}

type reportReq struct {
	Reason string `json:"reason"`
}

// handleChatReport reports the conversation with {username} to the admins.
func (s *Server) handleChatReport(w http.ResponseWriter, r *http.Request) {
	var req reportReq
	if !decodeJSON(w, r, &req) {
		return
	}
	peer, ok := s.loadPeer(w, r)
	if !ok {
		return
	}
	reason := strings.TrimSpace(req.Reason)
	if n := utf8.RuneCountInString(reason); n < 3 || n > 500 {
		writeError(w, http.StatusBadRequest, "please describe the problem in 3-500 characters")
		return
	}
	ctx := r.Context()
	me := currentUser(r).ID
	var id string
	err := s.db.QueryRow(ctx, `INSERT INTO chat_reports (reporter_id, reported_id, reason) VALUES ($1, $2, $3) RETURNING id::text`,
		me, peer.ID, reason).Scan(&id)
	if isUniqueViolationOn(err, "chat_reports_one_open") {
		writeError(w, http.StatusConflict, "you have already reported this conversation; an admin will review it")
		return
	}
	if err != nil {
		serverError(w, err, "report")
		return
	}
	s.audit(ctx, me, "chat.report", id, map[string]string{"reported": peer.Username}, s.clientIP(r))
	writeJSON(w, http.StatusCreated, map[string]string{"id": id, "status": "open"})
}

// ---------- announcements ----------

type announcementRow struct {
	ID        string    `db:"id" json:"id"`
	Body      *string   `db:"body" json:"body"`
	HasImage  bool      `db:"has_image" json:"has_image"`
	CreatedAt time.Time `db:"created_at" json:"created_at"`
	Author    *string   `db:"author" json:"author"`
}

// handleAnnouncements lists the global channel (newest page, or older with
// ?before=) since the member joined, and marks it read up to now.
func (s *Server) handleAnnouncements(w http.ResponseWriter, r *http.Request) {
	before, ok := beforeParam(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	list, err := queryList[announcementRow](ctx, s.db, `
		SELECT a.id::text AS id, a.body, a.has_image, a.created_at, u.full_name AS author
		FROM announcements a LEFT JOIN users u ON u.id = a.author_id
		WHERE a.created_at >= `+announcementsFromSQL+` AND ($2::timestamptz IS NULL OR a.created_at < $2)
		ORDER BY a.created_at DESC LIMIT $3`, currentUser(r).ID, before, chatPageSize)
	if err != nil {
		serverError(w, err, "announcements")
		return
	}
	for i, j := 0, len(list)-1; i < j; i, j = i+1, j-1 {
		list[i], list[j] = list[j], list[i]
	}
	if before == nil {
		if _, err := s.db.Exec(ctx, `INSERT INTO announcement_reads (user_id, last_read_at) VALUES ($1, now())
			ON CONFLICT (user_id) DO UPDATE SET last_read_at = now()`, currentUser(r).ID); err != nil {
			serverError(w, err, "mark announcements read")
			return
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"announcements": list, "has_more": len(list) == chatPageSize})
}

func (s *Server) handleAnnouncementImage(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	var ctype string
	var data []byte
	err := s.db.QueryRow(r.Context(), `
		SELECT i.content_type, i.data FROM chat_images i JOIN announcements a ON a.id = i.announcement_id
		WHERE a.id = $2 AND a.created_at >= `+announcementsFromSQL, currentUser(r).ID, id).Scan(&ctype, &data)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusNotFound, "image not found")
		return
	}
	if err != nil {
		serverError(w, err, "load image")
		return
	}
	writeImage(w, ctype, data)
}

// handlePostAnnouncement: Super Admin only (enforced by the route).
func (s *Server) handlePostAnnouncement(w http.ResponseWriter, r *http.Request) {
	var req sendMessageReq
	if !decodeJSONLimit(w, r, &req, maxChatBodySize) {
		return
	}
	body := strings.TrimSpace(req.Body)
	if utf8.RuneCountInString(body) > maxAnnouncementChars {
		writeError(w, http.StatusBadRequest, "an announcement can be at most "+strconv.Itoa(maxAnnouncementChars)+" characters")
		return
	}
	var img []byte
	var ctype string
	if strings.TrimSpace(req.Image) != "" {
		var problem string
		if img, ctype, problem = decodeImage(req.Image, "image"); problem != "" {
			writeError(w, http.StatusBadRequest, problem)
			return
		}
	}
	if body == "" && img == nil {
		writeError(w, http.StatusBadRequest, "write an announcement or attach an image")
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
	var a announcementRow
	err = tx.QueryRow(ctx, `
		INSERT INTO announcements (author_id, body, has_image) VALUES ($1, $2, $3)
		RETURNING id::text, body, has_image, created_at, (SELECT full_name FROM users WHERE id = $1)`,
		me, nullIfEmpty(body), img != nil).Scan(&a.ID, &a.Body, &a.HasImage, &a.CreatedAt, &a.Author)
	if err != nil {
		serverError(w, err, "post announcement")
		return
	}
	if img != nil {
		if _, err := tx.Exec(ctx, `INSERT INTO chat_images (announcement_id, content_type, size_bytes, data) VALUES ($1, $2, $3, $4)`,
			a.ID, ctype, len(img), img); err != nil {
			serverError(w, err, "save image")
			return
		}
	}
	if err := tx.Commit(ctx); err != nil {
		serverError(w, err, "commit")
		return
	}
	s.audit(ctx, me, "announcement.post", a.ID, map[string]any{"chars": utf8.RuneCountInString(body), "image": img != nil}, s.clientIP(r))
	writeJSON(w, http.StatusCreated, a)
}

// handleDeleteAnnouncement: Super Admin only.
func (s *Server) handleDeleteAnnouncement(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	tag, err := s.db.Exec(r.Context(), `DELETE FROM announcements WHERE id = $1`, id)
	if err != nil {
		serverError(w, err, "delete announcement")
		return
	}
	if tag.RowsAffected() == 0 {
		writeError(w, http.StatusNotFound, "announcement not found")
		return
	}
	s.audit(r.Context(), currentUser(r).ID, "announcement.delete", id, nil, s.clientIP(r))
	w.WriteHeader(http.StatusNoContent)
}

// ---------- admin: reported conversations ----------

type chatReportRow struct {
	ID           string     `db:"id" json:"id"`
	Status       string     `db:"status" json:"status"`
	Reason       string     `db:"reason" json:"reason"`
	CreatedAt    time.Time  `db:"created_at" json:"created_at"`
	ClosedAt     *time.Time `db:"closed_at" json:"closed_at"`
	ClosedBy     *string    `db:"closed_by" json:"closed_by"`
	AdminNote    *string    `db:"admin_note" json:"admin_note"`
	Reporter     *string    `db:"reporter" json:"reporter"`
	ReporterName string     `db:"reporter_name" json:"reporter_name"`
	Reported     *string    `db:"reported" json:"reported"`
	ReportedName string     `db:"reported_name" json:"reported_name"`
	Messages     int        `db:"messages" json:"messages"`
}

// handleAdminChatReports: ?status=open (default) | closed | all.
func (s *Server) handleAdminChatReports(w http.ResponseWriter, r *http.Request) {
	status := r.URL.Query().Get("status")
	switch status {
	case "":
		status = "open"
	case "open", "closed", "all":
	default:
		writeError(w, http.StatusBadRequest, "status must be open, closed or all")
		return
	}
	list, err := queryList[chatReportRow](r.Context(), s.db, `
		SELECT c.id::text AS id, c.status, c.reason, c.created_at, c.closed_at, cb.username AS closed_by, c.admin_note,
		       a.username AS reporter, a.full_name AS reporter_name, b.username AS reported, b.full_name AS reported_name,
		       (SELECT count(*) FROM chat_messages WHERE `+strings.NewReplacer("$1", "c.reporter_id", "$2", "c.reported_id").Replace(pairWhere)+`)::int AS messages
		FROM chat_reports c JOIN users a ON a.id = c.reporter_id JOIN users b ON b.id = c.reported_id
		LEFT JOIN users cb ON cb.id = c.closed_by
		WHERE ($1 = 'all' OR c.status = $1)
		ORDER BY c.created_at DESC LIMIT 200`, status)
	if err != nil {
		serverError(w, err, "chat reports")
		return
	}
	writeJSON(w, http.StatusOK, list)
}

type reportedMessageRow struct {
	ID           string    `db:"id" json:"id"`
	Sender       *string   `db:"sender" json:"sender"`
	FromReporter bool      `db:"from_reporter" json:"from_reporter"`
	Body         *string   `db:"body" json:"body"`
	HasImage     bool      `db:"has_image" json:"has_image"`
	CreatedAt    time.Time `db:"created_at" json:"created_at"`
}

// handleAdminChatReportMessages shows the reported conversation (only the two
// people in the report). Every view is audit-logged.
func (s *Server) handleAdminChatReportMessages(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	var reporter, reported string
	err := s.db.QueryRow(ctx, `SELECT reporter_id::text, reported_id::text FROM chat_reports WHERE id = $1`, id).Scan(&reporter, &reported)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusNotFound, "report not found")
		return
	}
	if err != nil {
		serverError(w, err, "load report")
		return
	}
	list, err := queryList[reportedMessageRow](ctx, s.db, `
		SELECT m.id::text AS id, u.username AS sender, m.sender_id = $1 AS from_reporter, m.body, m.has_image, m.created_at
		FROM chat_messages m JOIN users u ON u.id = m.sender_id
		WHERE `+strings.NewReplacer("sender_id", "m.sender_id", "recipient_id", "m.recipient_id").Replace(pairWhere)+`
		ORDER BY m.created_at ASC LIMIT 2000`, reporter, reported)
	if err != nil {
		serverError(w, err, "report messages")
		return
	}
	s.audit(ctx, currentUser(r).ID, "admin.chat_report_view", id, nil, s.clientIP(r))
	writeJSON(w, http.StatusOK, list)
}

// handleAdminChatReportImage serves an image from a reported conversation.
func (s *Server) handleAdminChatReportImage(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	msgID := r.PathValue("message")
	if !uuidRe.MatchString(msgID) {
		writeError(w, http.StatusNotFound, "image not found")
		return
	}
	var ctype string
	var data []byte
	err := s.db.QueryRow(r.Context(), `
		SELECT i.content_type, i.data FROM chat_reports c
		JOIN chat_messages m ON LEAST(m.sender_id, m.recipient_id) = LEAST(c.reporter_id, c.reported_id)
		                    AND GREATEST(m.sender_id, m.recipient_id) = GREATEST(c.reporter_id, c.reported_id)
		JOIN chat_images i ON i.message_id = m.id
		WHERE c.id = $1 AND m.id = $2`, id, msgID).Scan(&ctype, &data)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusNotFound, "image not found")
		return
	}
	if err != nil {
		serverError(w, err, "load image")
		return
	}
	writeImage(w, ctype, data)
}

type closeReportReq struct {
	Note string `json:"note"`
}

func (s *Server) handleAdminChatReportClose(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	var req closeReportReq
	if !decodeJSON(w, r, &req) {
		return
	}
	note := strings.TrimSpace(req.Note)
	if utf8.RuneCountInString(note) > 500 {
		writeError(w, http.StatusBadRequest, "the note can be at most 500 characters")
		return
	}
	ctx := r.Context()
	actor := currentUser(r).ID
	tag, err := s.db.Exec(ctx, `UPDATE chat_reports SET status = 'closed', closed_at = now(), closed_by = $2, admin_note = $3
		WHERE id = $1 AND status = 'open'`, id, actor, nullIfEmpty(note))
	if err != nil {
		serverError(w, err, "close report")
		return
	}
	if tag.RowsAffected() == 0 {
		writeError(w, http.StatusConflict, "this report is not open")
		return
	}
	s.audit(ctx, actor, "admin.chat_report_close", id, map[string]string{"note": note}, s.clientIP(r))
	writeJSON(w, http.StatusOK, map[string]string{"id": id, "status": "closed"})
}
