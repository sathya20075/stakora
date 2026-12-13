package api

import (
	"net/http"
	"regexp"
	"strings"
)

// usernameConstraint is the unique index that keeps usernames one-per-account.
const usernameConstraint = "users_username_key"

var usernameRe = regexp.MustCompile(`^[a-z][a-z0-9_]{2,29}$`)

// Names that could be mistaken for staff or the system.
var reservedUsernames = map[string]bool{
	"admin": true, "administrator": true, "root": true, "system": true, "support": true,
	"help": true, "staff": true, "moderator": true, "xcrypto": true, "x_crypto": true, "stakora": true, "stakora_official": true, "makeadeal": true, "make_a_deal": true, "makeadeal_official": true,
	"official": true, "security": true, "api": true, "null": true, "undefined": true,
}

func normalizeUsername(u string) string { return strings.ToLower(strings.TrimSpace(u)) }

// validateUsername returns a user-facing message, or "" when the name is acceptable.
func validateUsername(u string) string {
	if !usernameRe.MatchString(u) {
		return "username must be 3-30 characters: start with a letter, then letters, numbers or underscore"
	}
	if reservedUsernames[u] {
		return "this username is reserved, please choose another"
	}
	return ""
}

const usernameTakenMsg = "this username is already taken"

type setUsernameReq struct {
	Username string `json:"username"`
}

// handleSetUsername lets an account without a username (created before usernames
// existed, or via Google) choose one. It cannot be changed afterwards via the API.
func (s *Server) handleSetUsername(w http.ResponseWriter, r *http.Request) {
	var req setUsernameReq
	if !decodeJSON(w, r, &req) {
		return
	}
	name := normalizeUsername(req.Username)
	if msg := validateUsername(name); msg != "" {
		writeError(w, http.StatusBadRequest, msg)
		return
	}
	ctx := r.Context()
	id := currentUser(r).ID
	tag, err := s.db.Exec(ctx,
		`UPDATE users SET username = $2, updated_at = now() WHERE id = $1 AND username IS NULL`, id, name)
	if isUniqueViolationOn(err, usernameConstraint) {
		writeError(w, http.StatusConflict, usernameTakenMsg)
		return
	}
	if err != nil {
		serverError(w, err, "set username")
		return
	}
	if tag.RowsAffected() == 0 {
		writeError(w, http.StatusConflict, "your username is already set")
		return
	}
	s.audit(ctx, id, "user.username_set", id, map[string]string{"username": name}, s.clientIP(r))
	s.handleGetMe(w, r)
}
