package api

import (
	"context"
	"errors"
	"net/http"

	"github.com/jackc/pgx/v5"
)

// ---------- Sponsor ID (Add user) ----------
//
// The sponsor is the member who referred the new user, entered by username on
// "Add user". It can be any active member (the admin by default). The sponsor
// earns the referral bonus on the new user's stakes (team_bonus.go) and is shown
// on the new user's Profile. created_by still records the admin who made the account.

type sponsorInfo struct {
	ID       string `json:"-"`
	Username string `json:"username"`
	Name     string `json:"name"`
}

var errSponsorNotFound = errors.New("sponsor not found")

const sponsorNotFoundMsg = "no active member has this sponsor ID; please check the username"

// findSponsor looks up an active member by (normalized) username.
func findSponsor(ctx context.Context, q dbtx, username string) (*sponsorInfo, error) {
	sp := &sponsorInfo{}
	err := q.QueryRow(ctx, `
		SELECT id::text, username,
		       COALESCE(NULLIF(btrim(COALESCE(first_name, '') || ' ' || COALESCE(last_name, '')), ''), full_name, username)
		FROM users WHERE username = $1 AND status = 'active'`, username).
		Scan(&sp.ID, &sp.Username, &sp.Name)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, errSponsorNotFound
	}
	return sp, err
}

// handleLookupSponsor (admin "Add user"): GET /api/admin/sponsors/lookup?username=
// confirms the sponsor ID belongs to an active member and returns their name.
func (s *Server) handleLookupSponsor(w http.ResponseWriter, r *http.Request) {
	name := normalizeUsername(r.URL.Query().Get("username"))
	if !usernameRe.MatchString(name) {
		writeError(w, http.StatusNotFound, sponsorNotFoundMsg)
		return
	}
	sp, err := findSponsor(r.Context(), s.db, name)
	if errors.Is(err, errSponsorNotFound) {
		writeError(w, http.StatusNotFound, sponsorNotFoundMsg)
		return
	}
	if err != nil {
		serverError(w, err, "look up sponsor")
		return
	}
	writeJSON(w, http.StatusOK, sp)
}
