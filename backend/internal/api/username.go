package api

import (
	"fmt"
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

// ---------- Username suggestions (admin "Add user") ----------

const (
	suggestCount      = 5
	suggestFirstNum   = 7 // david007, david008, ...
	suggestMaxBaseLen = 26
)

var nonUsernameChars = regexp.MustCompile(`[^a-z0-9_]+`)

// usernameBase turns what the admin typed ("David K.", "007david") into a
// usable stem: lowercase, only a-z 0-9 _, starting with a letter, short enough
// to take a 3-digit number. Returns "" when nothing usable is left.
func usernameBase(typed string) string {
	b := nonUsernameChars.ReplaceAllString(strings.ToLower(strings.TrimSpace(typed)), "")
	b = strings.TrimLeft(b, "0123456789_")
	b = strings.TrimRight(b, "0123456789") // "david007" -> "david", so suggestions stay in one series
	if len(b) > suggestMaxBaseLen {
		b = b[:suggestMaxBaseLen]
	}
	return strings.TrimRight(b, "_")
}

type usernameSuggestion struct {
	Username    string   `json:"username"`    // the name as it would be saved
	Valid       bool     `json:"valid"`       // meets the username rules
	Message     string   `json:"message"`     // why it can't be used, if it can't
	Available   bool     `json:"available"`   // valid, not reserved and not taken
	Suggestions []string `json:"suggestions"` // free alternatives, e.g. david007
}

// handleSuggestUsernames checks the typed username against the database and
// suggests free alternatives (name + 3-digit number). Taken names are looked
// up in one query, so every suggestion was free at the time of the check; the
// unique index still decides if two admins pick the same name at once.
func (s *Server) handleSuggestUsernames(w http.ResponseWriter, r *http.Request) {
	typed := r.URL.Query().Get("q")
	if len(typed) > 100 {
		typed = typed[:100]
	}
	name := normalizeUsername(typed)
	base := usernameBase(typed)
	res := usernameSuggestion{Username: name, Suggestions: []string{}}
	if msg := validateUsername(name); msg != "" {
		res.Message = msg
	} else {
		res.Valid = true
	}
	if base == "" && !res.Valid {
		writeJSON(w, http.StatusOK, res)
		return
	}

	ctx := r.Context()
	// base and name contain only [a-z0-9_] (or are checked below), so they are safe inside the pattern.
	taken := map[string]bool{}
	rows, err := s.db.Query(ctx, `
		SELECT username FROM users
		WHERE username = $1 OR username ~ ('^' || $2 || '[0-9]{3,4}$')`, name, base)
	if err != nil {
		serverError(w, err, "look up usernames")
		return
	}
	for rows.Next() {
		var u string
		if err := rows.Scan(&u); err != nil {
			rows.Close()
			serverError(w, err, "scan usernames")
			return
		}
		taken[u] = true
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		serverError(w, err, "read usernames")
		return
	}

	if res.Valid && taken[name] {
		res.Message = usernameTakenMsg
	}
	res.Available = res.Valid && !taken[name]

	if base != "" {
		for n := suggestFirstNum; n <= 9999 && len(res.Suggestions) < suggestCount; n++ {
			c := fmt.Sprintf("%s%03d", base, n)
			if c == name || taken[c] || validateUsername(c) != "" {
				continue
			}
			res.Suggestions = append(res.Suggestions, c)
		}
	}
	writeJSON(w, http.StatusOK, res)
}
