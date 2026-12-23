package main

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"math/big"
	"regexp"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"makeadeal/internal/security"
)

// Unambiguous characters only (no 0/O, 1/l/I) so the password is easy to share.
const pwLetters = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ"
const pwDigits = "23456789"

var usernameRe = regexp.MustCompile(`^[a-z][a-z0-9_]{2,29}$`)

func randomFrom(set string) byte {
	n, err := rand.Int(rand.Reader, big.NewInt(int64(len(set))))
	if err != nil {
		panic(err)
	}
	return set[n.Int64()]
}

// generatePassword returns a 16-character random password with letters and
// digits (meets the app's rule: 10+ chars, at least one letter and one digit).
func generatePassword() string {
	all := pwLetters + pwDigits
	b := make([]byte, 16)
	for i := range b {
		b[i] = randomFrom(all)
	}
	// Guarantee at least one letter and one digit at random positions.
	p1, _ := rand.Int(rand.Reader, big.NewInt(8))
	p2, _ := rand.Int(rand.Reader, big.NewInt(8))
	b[p1.Int64()] = randomFrom(pwLetters)
	b[8+p2.Int64()] = randomFrom(pwDigits)
	return string(b)
}

// usernameFromEmail turns "jane_doe@example.com" into "jane_doe".
func usernameFromEmail(email string) string {
	local := strings.ToLower(strings.SplitN(email, "@", 2)[0])
	var sb strings.Builder
	for _, r := range local {
		switch {
		case r >= 'a' && r <= 'z', r >= '0' && r <= '9', r == '_':
			sb.WriteRune(r)
		case r == '.' || r == '-' || r == '+':
			sb.WriteRune('_')
		}
	}
	u := sb.String()
	if u == "" || u[0] < 'a' || u[0] > 'z' {
		u = "admin_" + u
	}
	if len(u) > 30 {
		u = u[:30]
	}
	for len(u) < 3 {
		u += "_"
	}
	return u
}

// createAdmin makes email an admin with a fresh random password and returns
// (username, password, crypto ID). A new account is created if none exists; an existing
// account is promoted and its password replaced. The database refuses it if 2
// other admins already exist (migration 011).
func createAdmin(ctx context.Context, pool *pgxpool.Pool, email string) (string, string, string, error) {
	email = strings.ToLower(strings.TrimSpace(email))
	if !strings.Contains(email, "@") {
		return "", "", "", errors.New("a valid email is required")
	}
	password := generatePassword()
	hash, err := security.HashPassword(password)
	if err != nil {
		return "", "", "", err
	}

	tx, err := pool.Begin(ctx)
	if err != nil {
		return "", "", "", err
	}
	defer tx.Rollback(ctx)

	var id string
	var username *string
	err = tx.QueryRow(ctx, `SELECT id::text, username FROM users WHERE email = $1 FOR UPDATE`, email).Scan(&id, &username)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		base := usernameFromEmail(email)
		name := base
		for i := 2; ; i++ {
			var taken bool
			if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM users WHERE username = $1)`, name).Scan(&taken); err != nil {
				return "", "", "", err
			}
			if !taken {
				break
			}
			name = fmt.Sprintf("%s%d", base, i)
		}
		if !usernameRe.MatchString(name) {
			return "", "", "", fmt.Errorf("could not derive a valid username from %q", email)
		}
		_, err = tx.Exec(ctx, `
			INSERT INTO users (username, email, password_hash, full_name, role)
			VALUES ($1, $2, $3, $1, 'admin')`, name, email, hash)
		username = &name
	case err != nil:
		return "", "", "", err
	default:
		_, err = tx.Exec(ctx, `
			UPDATE users SET role = CASE WHEN role = 'super_admin' THEN role ELSE 'admin' END, password_hash = $2, failed_logins = 0, locked_until = NULL, updated_at = now()
			WHERE id = $1`, id, hash)
		if err == nil {
			// The old password no longer works: sign out existing sessions.
			_, err = tx.Exec(ctx, `UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`, id)
		}
	}
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.ConstraintName == "users_max_two_admins" {
		return "", "", "", errors.New("2 admins already exist; revoke one first")
	}
	if err != nil {
		return "", "", "", err
	}
	var cryptoID string
	if err := tx.QueryRow(ctx, `SELECT crypto_id FROM users WHERE email = $1`, email).Scan(&cryptoID); err != nil {
		return "", "", "", err
	}
	if err := tx.Commit(ctx); err != nil {
		return "", "", "", err
	}
	login := email
	if username != nil {
		login = *username
	}
	return login, password, cryptoID, nil
}
