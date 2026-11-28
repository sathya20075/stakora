package api

import (
	"context"

	"github.com/jackc/pgx/v5"
)

// treeLockID serialises every change to the binary tree, so two concurrent
// "Add user" requests can never double-book a slot.
const treeLockID = 727275

func lockTree(ctx context.Context, tx pgx.Tx) error {
	_, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock($1)`, treeLockID)
	return err
}
