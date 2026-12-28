package api

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"time"

	"makeadeal/internal/security"
)

// ---------- binary tree placement ----------

const (
	binaryViewDepth    = 3    // levels shown below the viewed node (1 + 2 + 4 + 8 = 15 nodes)
	maxCreatedPerDay   = 1000 // accounts one admin may create per 24 hours (abuse / runaway-script guard)
	maxMemberAdds      = 20   // the same for an ordinary member; each account also sends an email
	minAgeYears        = 18
	placementSlotIndex = "users_placement_slot_key"
)

func parseSide(s string) (string, bool) {
	switch strings.ToUpper(strings.TrimSpace(s)) {
	case "L", "LEFT":
		return "L", true
	case "R", "RIGHT":
		return "R", true
	}
	return "", false
}

func sideName(side string) string {
	if side == "L" {
		return "Left"
	}
	return "Right"
}

// spilloverSlot finds where a new user goes when rootID picks a leg: follow the
// chosen side (outer-left or outer-right edge) down to the first node whose slot
// on that side is free. The slot is therefore always available.
func spilloverSlot(ctx context.Context, q dbtx, rootID, side string) (string, error) {
	var parentID string
	err := q.QueryRow(ctx, `
		WITH RECURSIVE leg AS (
			SELECT $1::uuid AS id, 0 AS depth
			UNION ALL
			SELECT u.id, l.depth + 1 FROM users u JOIN leg l ON u.placement_parent_id = l.id AND u.placement_side = $2
		)
		SELECT id::text FROM leg ORDER BY depth DESC LIMIT 1`, rootID, side).Scan(&parentID)
	return parentID, err
}

// inBinarySubtree reports whether nodeID is ancestorID or sits below it.
// Walks up from nodeID, so the cost is the node's depth, not the tree size.
func inBinarySubtree(ctx context.Context, q dbtx, ancestorID, nodeID string) (bool, error) {
	var ok bool
	err := q.QueryRow(ctx, `
		WITH RECURSIVE up AS (
			SELECT id, placement_parent_id FROM users WHERE id = $2::uuid
			UNION ALL
			SELECT u.id, u.placement_parent_id FROM users u JOIN up ON u.id = up.placement_parent_id
		)
		SELECT EXISTS (SELECT 1 FROM up WHERE id = $1::uuid)`, ancestorID, nodeID).Scan(&ok)
	return ok, err
}

// ---------- GET /api/me/placement?side=L ----------

type placementPreview struct {
	Side           string  `json:"side"`
	SideName       string  `json:"side_name"`
	ParentID       string  `json:"parent_id"`
	ParentUsername *string `json:"parent_username"`
	ParentFullName string  `json:"parent_full_name"`
	DirectUnderYou bool    `json:"direct_under_you"`
}

func (s *Server) previewPlacement(ctx context.Context, q dbtx, rootID, side string) (*placementPreview, error) {
	parentID, err := spilloverSlot(ctx, q, rootID, side)
	if err != nil {
		return nil, err
	}
	p := &placementPreview{Side: side, SideName: sideName(side), ParentID: parentID, DirectUnderYou: parentID == rootID}
	err = q.QueryRow(ctx, `SELECT username, full_name FROM users WHERE id = $1`, parentID).Scan(&p.ParentUsername, &p.ParentFullName)
	return p, err
}

// handlePlacementPreview tells the Main ID exactly where a new user would be
// placed on the chosen side, so they can confirm it before creating the account.
func (s *Server) handlePlacementPreview(w http.ResponseWriter, r *http.Request) {
	side, ok := parseSide(r.URL.Query().Get("side"))
	if !ok {
		writeError(w, http.StatusBadRequest, "side must be Left or Right")
		return
	}
	p, err := s.previewPlacement(r.Context(), s.db, currentUser(r).ID, side)
	if err != nil {
		serverError(w, err, "placement preview")
		return
	}
	writeJSON(w, http.StatusOK, p)
}

// ---------- POST /api/me/downline (Add user) ----------

type addDownlineReq struct {
	Username         string `json:"username"`
	FirstName        string `json:"first_name"`
	LastName         string `json:"last_name"`
	Email            string `json:"email"`
	Password         string `json:"password"`
	ConfirmPassword  string `json:"confirm_password"`
	DateOfBirth      string `json:"date_of_birth"` // YYYY-MM-DD
	Phone            string `json:"phone"`         // with country code, e.g. +919876543210
	Side             string `json:"side"`          // L | R
	ConfirmPlacement bool   `json:"confirm_placement"`
	ExpectedParentID string `json:"expected_parent_id"` // from the preview the user confirmed
	SponsorUsername  string `json:"sponsor_username"`   // Sponsor ID: who referred the user; empty = the creator
}

const phoneFormatMsg = "phone must include the country code, e.g. +91 9876543210"

func parseDOB(s string) (time.Time, string) {
	dob, err := time.Parse("2006-01-02", strings.TrimSpace(s))
	if err != nil {
		return time.Time{}, "date of birth must be a valid date"
	}
	now := time.Now().UTC()
	if dob.Year() < 1900 || dob.After(now) {
		return time.Time{}, "date of birth must be a valid date"
	}
	if dob.AddDate(minAgeYears, 0, 0).After(now) {
		return time.Time{}, "the new user must be at least 18 years old"
	}
	return dob, ""
}

// handleAddDownline lets any member create a new account on their own Left or
// Right leg (spillover to the bottom of that leg). The sponsor is the member
// named in the Sponsor ID field (the creator if left empty); the creator shares
// the username, and the new user chooses their password when activating.
func (s *Server) handleAddDownline(w http.ResponseWriter, r *http.Request) {
	var req addDownlineReq
	if !decodeJSON(w, r, &req) {
		return
	}
	// 1-3: validate everything before touching the tree.
	side, ok := parseSide(req.Side)
	if !ok {
		writeError(w, http.StatusBadRequest, "please select the Left or Right position")
		return
	}
	username := normalizeUsername(req.Username)
	if msg := validateUsername(username); msg != "" {
		writeError(w, http.StatusBadRequest, msg)
		return
	}
	firstName, lastName := cleanPersonName(req.FirstName), cleanPersonName(req.LastName)
	if msg := personNameProblem("first name", firstName); msg != "" {
		writeError(w, http.StatusBadRequest, msg)
		return
	}
	if msg := personNameProblem("last name", lastName); msg != "" {
		writeError(w, http.StatusBadRequest, msg)
		return
	}
	email := normalizeEmail(req.Email)
	if len(email) > 254 || !emailRe.MatchString(email) {
		writeError(w, http.StatusBadRequest, "a valid email is required")
		return
	}
	// The member chooses their own password from the activation email, so any
	// password sent here (by an older app) is ignored. Without email there is
	// no such link; then one may be given.
	mailOn := s.mail.Enabled()
	setPassword := !mailOn && req.Password != ""
	if setPassword {
		if msg := validatePassword(req.Password); msg != "" {
			writeError(w, http.StatusBadRequest, msg)
			return
		}
		if req.Password != req.ConfirmPassword {
			writeError(w, http.StatusBadRequest, "passwords do not match")
			return
		}
	}
	dob, msg := parseDOB(req.DateOfBirth)
	if msg != "" {
		writeError(w, http.StatusBadRequest, msg)
		return
	}
	phone := normalizePhone(req.Phone)
	if !phoneRe.MatchString(phone) {
		writeError(w, http.StatusBadRequest, phoneFormatMsg)
		return
	}
	sponsorName := normalizeUsername(req.SponsorUsername)
	if sponsorName != "" && !usernameRe.MatchString(sponsorName) {
		writeError(w, http.StatusBadRequest, sponsorNotFoundMsg)
		return
	}
	// 5: the Main ID must have confirmed the placement.
	if !req.ConfirmPlacement {
		writeError(w, http.StatusBadRequest, "please confirm the selected placement")
		return
	}

	ctx := r.Context()
	creator := currentUser(r).ID
	byAdmin := currentUser(r).Role != roleUser
	// The creator knows the password, so a member must not be able to open the
	// account of an email that is configured to become an admin.
	if !byAdmin && (email == s.cfg.SuperAdminEmail || slices.Contains(s.cfg.AdminEmails, email)) {
		writeError(w, http.StatusForbidden, "this email can't be used here; please ask an admin to add this person")
		return
	}
	limit := maxMemberAdds
	if byAdmin {
		limit = maxCreatedPerDay
	}
	var recent int
	if err := s.db.QueryRow(ctx,
		`SELECT count(*) FROM users WHERE created_by = $1 AND created_at > now() - interval '24 hours'`, creator).Scan(&recent); err != nil {
		serverError(w, err, "count created users")
		return
	}
	if recent >= limit {
		writeError(w, http.StatusTooManyRequests, fmt.Sprintf("you can add up to %d users in 24 hours; please try again later", limit))
		return
	}
	var hash *string // NULL: no password yet, so nobody can sign in
	if setPassword {
		h, err := security.HashPassword(req.Password)
		if err != nil {
			serverError(w, err, "hash password")
			return
		}
		hash = &h
	}

	tx, err := s.db.Begin(ctx)
	if err != nil {
		serverError(w, err, "begin tx")
		return
	}
	defer tx.Rollback(ctx)
	if err := lockTree(ctx, tx); err != nil {
		serverError(w, err, "lock")
		return
	}

	// The sponsor must be an active member (checked under the tree lock). With
	// no Sponsor ID the creator is the sponsor, even if they have no username yet.
	var sponsor *sponsorInfo
	if sponsorName == "" {
		sponsor, err = findSponsorByID(ctx, tx, creator)
	} else {
		sponsor, err = findSponsor(ctx, tx, sponsorName)
	}
	if errors.Is(err, errSponsorNotFound) {
		writeError(w, http.StatusBadRequest, sponsorNotFoundMsg)
		return
	}
	if err != nil {
		serverError(w, err, "find sponsor")
		return
	}

	// 4: work out (and verify) the position on the chosen side.
	place, err := s.previewPlacement(ctx, tx, creator, side)
	if err != nil {
		serverError(w, err, "placement")
		return
	}
	if req.ExpectedParentID != "" && req.ExpectedParentID != place.ParentID {
		writeJSON(w, http.StatusConflict, map[string]any{
			"error":     "the " + strings.ToLower(place.SideName) + " position changed while you were filling the form; please review and confirm the new placement",
			"placement": place,
		})
		return
	}

	// 6: create the account.
	var newID, cryptoID string
	err = tx.QueryRow(ctx, `
		INSERT INTO users (username, email, password_hash, full_name, first_name, last_name, phone, date_of_birth,
		                   sponsor_id, sponsor_set_at, created_by,
		                   placement_parent_id, placement_side, placed_at)
		VALUES ($1, $2, $3, $9 || ' ' || $10, $9, $10, $4, $5, $11, now(), $6, $7, $8, now())
		RETURNING id::text, crypto_id`,
		username, email, hash, phone, dob, creator, place.ParentID, side, firstName, lastName, sponsor.ID).Scan(&newID, &cryptoID)
	switch {
	case isUniqueViolationOn(err, usernameConstraint):
		writeError(w, http.StatusConflict, usernameTakenMsg)
		return
	case isUniqueViolationOn(err, "users_phone_key"):
		writeError(w, http.StatusConflict, "this phone number is already registered to another account")
		return
	case isUniqueViolationOn(err, placementSlotIndex):
		writeError(w, http.StatusConflict, "that position was just taken, please try again")
		return
	case isUniqueViolation(err):
		writeError(w, http.StatusConflict, "an account with this email already exists")
		return
	case err != nil:
		serverError(w, err, "create downline user")
		return
	}
	// 7: the new member activates the account from the link in their email.
	var token string
	if mailOn {
		if token, err = s.newActivation(ctx, tx, newID, email, s.clientIP(r)); err != nil {
			serverError(w, err, "save activation")
			return
		}
	}
	if err := tx.Commit(ctx); err != nil {
		serverError(w, err, "commit")
		return
	}
	if mailOn {
		s.sendActivationEmail(newID, email, firstName, username, token)
		action := "auth.activation_sent"
		if byAdmin {
			action = "admin.activation_sent"
		}
		s.audit(ctx, creator, action, newID, nil, s.clientIP(r))
	}
	s.audit(ctx, creator, "team.user_created", newID,
		map[string]string{"username": username, "side": side, "parent_id": place.ParentID, "sponsor": sponsor.Username}, s.clientIP(r))
	if byAdmin {
		s.PromoteBootstrapAdmins(ctx)
	}

	writeJSON(w, http.StatusCreated, map[string]any{
		"user":       map[string]any{"id": newID, "crypto_id": cryptoID, "username": username, "email": email, "email_verified": false},
		"activation": map[string]any{"email_sent": mailOn, "expires_in_hours": int(activationTTL.Hours())},
		"placement":  place,
		"sponsor":    sponsor,
	})
}

// ---------- GET /api/me/binary?root=<id> ----------

type binaryNode struct {
	ID          string      `json:"id"`
	CryptoID    string      `json:"crypto_id"`
	Username    *string     `json:"username"`
	FullName    string      `json:"full_name"`
	Side        *string     `json:"side"`
	JoinedAt    time.Time   `json:"joined_at"`
	ActiveStake string      `json:"active_stake"`     // coins
	ActiveUSD   string      `json:"active_stake_usd"` // their value when staked
	Left        *binaryNode `json:"left"`
	Right       *binaryNode `json:"right"`
	HasLeft     bool        `json:"has_left"` // true even when the child is below the shown depth
	HasRight    bool        `json:"has_right"`
	parentID    *string
}

// activeUSDSQL is the USD value of the active stakes of the user with the given
// id: the package price, else coins x price when staked. The few oldest stakes
// have neither; they count at the last known price (live, NULL if none).
func activeUSDSQL(userID, live string) string {
	return `COALESCE((SELECT SUM(COALESCE(st.usdt_amount, st.amount * st.bdx_price, st.amount * ` + live + `::numeric))
		FROM stakes st WHERE st.user_id = ` + userID + ` AND st.status = 'active'), 0)`
}

type legStats struct {
	Members     int    `json:"members"`
	ActiveStake string `json:"active_stake"`     // coins
	ActiveUSD   string `json:"active_stake_usd"` // their value when staked
}

// handleMyBinary returns the binary tree of the logged-in user, or of a member
// of their own downline when ?root= is given (anyone else's tree is refused).
func (s *Server) handleMyBinary(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	viewer := currentUser(r).ID
	root := viewer
	if q := strings.TrimSpace(r.URL.Query().Get("root")); q != "" && q != viewer {
		if !uuidRe.MatchString(q) {
			writeError(w, http.StatusBadRequest, "invalid member")
			return
		}
		ok, err := inBinarySubtree(ctx, s.db, viewer, q)
		if err != nil {
			serverError(w, err, "check subtree")
			return
		}
		if !ok {
			writeError(w, http.StatusNotFound, "member not found in your team")
			return
		}
		root = q
	}

	var live *string
	if q, err := bdxPrice.lastKnown(ctx); err == nil {
		live = &q.Price
	}
	rows, err := s.db.Query(ctx, `
		WITH RECURSIVE sub AS (
			SELECT id, 0 AS depth FROM users WHERE id = $1
			UNION ALL
			SELECT u.id, s.depth + 1 FROM users u JOIN sub s ON u.placement_parent_id = s.id WHERE s.depth < $2
		)
		SELECT u.id::text, u.crypto_id, u.placement_parent_id::text, u.placement_side, u.username, u.full_name, u.created_at,
		       COALESCE((SELECT SUM(amount) FROM stakes st WHERE st.user_id = u.id AND st.status = 'active'), 0)::text,
		       ROUND(`+activeUSDSQL("u.id", "$3")+`, 2)::text,
		       EXISTS (SELECT 1 FROM users c WHERE c.placement_parent_id = u.id AND c.placement_side = 'L'),
		       EXISTS (SELECT 1 FROM users c WHERE c.placement_parent_id = u.id AND c.placement_side = 'R')
		FROM sub JOIN users u ON u.id = sub.id
		ORDER BY sub.depth`, root, binaryViewDepth, live)
	if err != nil {
		serverError(w, err, "binary tree")
		return
	}
	nodes := map[string]*binaryNode{}
	var order []*binaryNode
	for rows.Next() {
		n := &binaryNode{}
		if err := rows.Scan(&n.ID, &n.CryptoID, &n.parentID, &n.Side, &n.Username, &n.FullName, &n.JoinedAt,
			&n.ActiveStake, &n.ActiveUSD, &n.HasLeft, &n.HasRight); err != nil {
			rows.Close()
			serverError(w, err, "scan binary node")
			return
		}
		nodes[n.ID] = n
		order = append(order, n)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		serverError(w, err, "binary rows")
		return
	}
	for _, n := range order {
		if n.ID == root || n.parentID == nil {
			continue
		}
		if p := nodes[*n.parentID]; p != nil {
			if n.Side != nil && *n.Side == "L" {
				p.Left = n
			} else {
				p.Right = n
			}
		}
	}

	// Whole-leg totals for the viewed node.
	legs := map[string]*legStats{"L": {ActiveStake: "0", ActiveUSD: "0"}, "R": {ActiveStake: "0", ActiveUSD: "0"}}
	lrows, err := s.db.Query(ctx, `
		WITH RECURSIVE leg AS (
			SELECT id, placement_side AS leg FROM users WHERE placement_parent_id = $1
			UNION ALL
			SELECT u.id, l.leg FROM users u JOIN leg l ON u.placement_parent_id = l.id
		)
		SELECT l.leg, count(*)::int,
		       COALESCE(SUM((SELECT SUM(amount) FROM stakes st WHERE st.user_id = l.id AND st.status = 'active')), 0)::text,
		       ROUND(SUM(`+activeUSDSQL("l.id", "$2")+`), 2)::text
		FROM leg l GROUP BY l.leg`, root, live)
	if err != nil {
		serverError(w, err, "leg totals")
		return
	}
	for lrows.Next() {
		var leg string
		st := &legStats{}
		if err := lrows.Scan(&leg, &st.Members, &st.ActiveStake, &st.ActiveUSD); err != nil {
			lrows.Close()
			serverError(w, err, "scan leg totals")
			return
		}
		legs[leg] = st
	}
	lrows.Close()

	var sponsor *teamPerson
	var sUser, sName *string
	if err := s.db.QueryRow(ctx, `
		SELECT sp.username, sp.full_name FROM users u LEFT JOIN users sp ON sp.id = u.sponsor_id WHERE u.id = $1`, viewer).
		Scan(&sUser, &sName); err != nil {
		serverError(w, err, "load sponsor")
		return
	}
	if sName != nil {
		sponsor = &teamPerson{Username: sUser, FullName: *sName}
	}

	rootNode := nodes[root]
	if rootNode == nil {
		writeError(w, http.StatusNotFound, "member not found in your team")
		return
	}
	var upID *string
	if root != viewer {
		upID = rootNode.parentID
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"viewer_id": viewer,
		"root":      rootNode,
		"up_id":     upID,
		"left":      legs["L"],
		"right":     legs["R"],
		"sponsor":   sponsor,
		"depth":     binaryViewDepth,
	})
}

type teamPerson struct {
	Username *string `json:"username"`
	FullName string  `json:"full_name"`
}
