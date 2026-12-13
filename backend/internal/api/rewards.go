package api

import (
	"context"
	"errors"
	"log/slog"
	"strconv"

	"github.com/jackc/pgx/v5"
)

// ---------- Monthly staking rewards ----------
//
// Each month after a stake starts, its reward is credited to the Monthly
// Returns balance. For USD-priced packages the reward is a USD amount (2 % of
// the package price), converted to BDX at the live KuCoin price on the day it
// is paid. Older stakes without a USD price get their fixed BDX monthly_reward.
// Payments are recorded in stake_rewards (one row per stake per month).

const rewardBatch = 500 // stakes handled per maintenance run

// payStakeRewards credits every month of stake id that is due and not yet paid.
// quote may be nil; a USD-priced stake with months due then fails with
// errPriceUnavailable (nothing is paid). Returns the number of months paid.
func payStakeRewards(ctx context.Context, tx pgx.Tx, id string, quote *priceQuote) (int, error) {
	var userID, asset, monthlyBDX string
	var monthlyUSD *string
	var tenure, due, paid int
	err := tx.QueryRow(ctx, `
		SELECT s.user_id::text, s.asset, s.monthly_reward::text, s.monthly_usd::text, s.tenure_months,
		       stake_months_elapsed(s.started_at, s.tenure_months, now()),
		       (SELECT COALESCE(max(month_no), 0) FROM stake_rewards r WHERE r.stake_id = s.id)
		FROM stakes s WHERE s.id = $1 AND s.status = 'active' FOR UPDATE`, id).
		Scan(&userID, &asset, &monthlyBDX, &monthlyUSD, &tenure, &due, &paid)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, nil // no longer active
	}
	if err != nil {
		return 0, err
	}
	if due <= paid {
		return 0, nil
	}
	if monthlyUSD != nil && quote == nil {
		return 0, errPriceUnavailable
	}
	for k := paid + 1; k <= due; k++ {
		var bdx, note string
		if monthlyUSD != nil {
			// The USD reward at today's price, rounded to 8 decimals.
			if err := tx.QueryRow(ctx, `
				INSERT INTO stake_rewards (stake_id, month_no, due_at, usd_amount, bdx_price, bdx_amount)
				SELECT $1, $2, s.started_at + make_interval(months => $2), $3::numeric, $4::numeric,
				       ROUND($3::numeric / $4::numeric, 8)
				FROM stakes s WHERE s.id = $1
				RETURNING bdx_amount::text`, id, k, *monthlyUSD, quote.Price).Scan(&bdx); err != nil {
				return 0, err
			}
			note = "Month " + strconv.Itoa(k) + " of " + strconv.Itoa(tenure) + ": " + trimZeros(*monthlyUSD) + " " + quoteCurrency +
				" at " + trimZeros(quote.Price) + " " + quoteCurrency + "/" + coinSymbol + " on " + quote.Source
		} else {
			if err := tx.QueryRow(ctx, `
				INSERT INTO stake_rewards (stake_id, month_no, due_at, bdx_amount)
				SELECT $1, $2, s.started_at + make_interval(months => $2), $3::numeric
				FROM stakes s WHERE s.id = $1
				RETURNING bdx_amount::text`, id, k, monthlyBDX).Scan(&bdx); err != nil {
				return 0, err
			}
			note = "Month " + strconv.Itoa(k) + " of " + strconv.Itoa(tenure)
		}
		if !positiveAmount(trimZeros(bdx)) {
			continue
		}
		if err := creditBucket(ctx, tx, userID, asset, bucketReturns, bdx); err != nil {
			return 0, err
		}
		if err := addLedgerBucket(ctx, tx, userID, asset, bucketReturns, bdx, false, "stake_reward", &id, note); err != nil {
			return 0, err
		}
	}
	return due - paid, nil
}

// RunStakeRewards pays every monthly reward that has fallen due. It is called
// by the hourly maintenance loop; a month is paid within the hour after it ends.
// If the live price is unavailable, USD rewards wait for the next run.
func (s *Server) RunStakeRewards(ctx context.Context) (int, error) {
	ids, err := queryList[struct {
		ID  string `db:"id"`
		USD bool   `db:"usd"`
	}](ctx, s.db, `
		SELECT s.id::text AS id, s.monthly_usd IS NOT NULL AS usd
		FROM stakes s
		WHERE s.status = 'active'
		  AND stake_months_elapsed(s.started_at, s.tenure_months, now()) >
		      (SELECT COALESCE(max(month_no), 0) FROM stake_rewards r WHERE r.stake_id = s.id)
		ORDER BY s.started_at
		LIMIT $1`, rewardBatch)
	if err != nil || len(ids) == 0 {
		return 0, err
	}
	var quote *priceQuote
	for _, x := range ids {
		if x.USD {
			if q, err := bdxPrice.quote(ctx); err == nil {
				quote = &q
			} else {
				slog.Warn("stake rewards: live price unavailable; USD rewards wait for the next run", "err", err)
			}
			break
		}
	}
	months := 0
	for _, x := range ids {
		if x.USD && quote == nil {
			continue
		}
		n, err := s.payOne(ctx, x.ID, quote)
		if err != nil {
			if ctx.Err() != nil {
				return months, ctx.Err()
			}
			slog.Error("stake rewards: pay", "stake", x.ID, "err", err)
			continue
		}
		months += n
	}
	return months, nil
}

func (s *Server) payOne(ctx context.Context, id string, quote *priceQuote) (int, error) {
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback(ctx)
	n, err := payStakeRewards(ctx, tx, id, quote)
	if err != nil {
		return 0, err
	}
	return n, tx.Commit(ctx)
}
