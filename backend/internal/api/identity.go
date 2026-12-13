package api

import (
	"net/http"

	"makeadeal/internal/govid"
	"makeadeal/internal/security"
)

// govIDConstraint is the unique index that enforces one government ID per account.
const govIDConstraint = "users_gov_id_key"

// govIDInput is a validated, encrypted government ID ready to store.
type govIDInput struct {
	Country *govid.Country
	Enc     []byte
	Hash    string
	Last4   string
}

// prepareGovID validates the ID for the chosen country. On failure it returns
// a user-facing message and a nil input.
func (s *Server) prepareGovID(countryCode, rawID string) (*govIDInput, string, error) {
	c := govid.Lookup(countryCode)
	if c == nil {
		return nil, "please select a supported country", nil
	}
	id := govid.Normalize(rawID)
	if len(id) > 32 || !c.Valid(id) {
		return nil, "please enter a valid " + c.IDLabel, nil
	}
	enc, err := security.Encrypt(s.cfg.EncryptionKey, []byte(id))
	if err != nil {
		return nil, "", err
	}
	return &govIDInput{
		Country: c,
		Enc:     enc,
		Hash:    security.KeyedHash(s.govIDKey, c.Code+"|"+c.IDType+"|"+id),
		Last4:   govid.Last4(id),
	}, "", nil
}

func duplicateGovIDMsg(c *govid.Country) string {
	return "this " + c.IDLabel + " is already registered to another Make A Deal account"
}

// handleCountries lists supported countries and the ID each one requires.
func (s *Server) handleCountries(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "public, max-age=3600")
	writeJSON(w, http.StatusOK, govid.List())
}

type setIdentityReq struct {
	Country string `json:"country"`
	GovID   string `json:"gov_id"`
}

// handleSetIdentity lets a user without an ID on file (Google sign-ups and
// accounts created before IDs were required) add one. It cannot be changed
// afterwards through the API.
func (s *Server) handleSetIdentity(w http.ResponseWriter, r *http.Request) {
	var req setIdentityReq
	if !decodeJSON(w, r, &req) {
		return
	}
	in, msg, err := s.prepareGovID(req.Country, req.GovID)
	if err != nil {
		serverError(w, err, "prepare gov id")
		return
	}
	if msg != "" {
		writeError(w, http.StatusBadRequest, msg)
		return
	}
	ctx := r.Context()
	id := currentUser(r).ID
	tx, err := s.db.Begin(ctx)
	if err != nil {
		serverError(w, err, "begin tx")
		return
	}
	defer tx.Rollback(ctx)
	tag, err := tx.Exec(ctx, `
		UPDATE users SET country = $2, gov_id_type = $3, gov_id_enc = $4, gov_id_last4 = $5,
		       gov_id_hash = $6, gov_id_added_at = now(), updated_at = now()
		WHERE id = $1 AND gov_id_hash IS NULL`,
		id, in.Country.Code, in.Country.IDType, in.Enc, in.Last4, in.Hash)
	if isUniqueViolationOn(err, govIDConstraint) {
		s.audit(ctx, id, "identity.duplicate_rejected", id, map[string]string{"country": in.Country.Code}, s.clientIP(r))
		writeError(w, http.StatusConflict, duplicateGovIDMsg(in.Country))
		return
	}
	if err != nil {
		serverError(w, err, "set identity")
		return
	}
	if tag.RowsAffected() == 0 {
		writeError(w, http.StatusConflict, "your government ID is already on file; contact support to change it")
		return
	}
	if _, err := grantWelcomeBonus(ctx, tx, id); err != nil {
		serverError(w, err, "welcome bonus")
		return
	}
	if err := tx.Commit(ctx); err != nil {
		serverError(w, err, "commit")
		return
	}
	s.audit(ctx, id, "identity.set", id, map[string]string{"country": in.Country.Code, "id_type": in.Country.IDType}, s.clientIP(r))
	s.handleGetMe(w, r)
}

// requireIdentity blocks money-moving actions until the user has a government
// ID on file, unless an admin has exempted them. Must be wrapped by requireAuth.
func (s *Server) requireIdentity(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var ok bool
		if err := s.db.QueryRow(r.Context(),
			`SELECT gov_id_hash IS NOT NULL OR gov_id_exempt FROM users WHERE id = $1`, currentUser(r).ID).Scan(&ok); err != nil {
			serverError(w, err, "check identity")
			return
		}
		if !ok {
			writeError(w, http.StatusForbidden, "please add your government ID in your profile first")
			return
		}
		next.ServeHTTP(w, r)
	})
}
