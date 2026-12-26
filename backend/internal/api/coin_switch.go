package api

import (
	"errors"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
)

// ---------- The switch from BDX to SOL (migration 036) ----------
//
// GET /api/me/coin-switch tells a member what happened to their coins: the
// rate used, and how much of their BDX (in balances and in stakes) became SOL.
// {"conversion": null} when no conversion has happened (e.g. a new install).

type coinSwitchInfo struct {
	From        string    `json:"from"`
	To          string    `json:"to"`
	FromUSDT    string    `json:"from_usdt"` // USDT per BDX used
	ToUSDT      string    `json:"to_usdt"`   // USDT per SOL used
	Rate        string    `json:"rate"`      // SOL per BDX
	Source      string    `json:"source"`
	ConvertedAt time.Time `json:"converted_at"`
	// This member's own amounts (zero if they held nothing then).
	BalancesFrom string `json:"balances_from"` // BDX in their three balances
	BalancesTo   string `json:"balances_to"`   // SOL credited for it
	StakedFrom   string `json:"staked_from"`   // BDX locked in open stakes
	StakedTo     string `json:"staked_to"`     // SOL those stakes now hold
}

func (s *Server) handleMyCoinSwitch(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	me := currentUser(r).ID
	var c coinSwitchInfo
	err := s.db.QueryRow(ctx, `
		SELECT c.from_asset, c.to_asset, trim_scale(c.from_usdt)::text, trim_scale(c.to_usdt)::text,
		       trim_scale(c.rate)::text, c.source, c.converted_at,
		       COALESCE((SELECT -SUM(amount) FROM ledger WHERE user_id = $1 AND kind = 'coin_conversion' AND asset = c.from_asset), 0)::text,
		       COALESCE((SELECT SUM(amount) FROM ledger WHERE user_id = $1 AND kind = 'coin_conversion' AND asset = c.to_asset), 0)::text,
		       COALESCE((SELECT SUM(i.old_value) FROM coin_conversion_items i JOIN stakes st ON st.id::text = i.row_ref
		                 WHERE i.conversion_id = c.id AND i.table_name = 'stakes' AND i.field = 'amount' AND st.user_id = $1), 0)::text,
		       COALESCE((SELECT SUM(i.new_value) FROM coin_conversion_items i JOIN stakes st ON st.id::text = i.row_ref
		                 WHERE i.conversion_id = c.id AND i.table_name = 'stakes' AND i.field = 'amount' AND st.user_id = $1), 0)::text
		FROM coin_conversions c WHERE c.to_asset = $2
		ORDER BY c.converted_at DESC LIMIT 1`, me, coinSymbol).
		Scan(&c.From, &c.To, &c.FromUSDT, &c.ToUSDT, &c.Rate, &c.Source, &c.ConvertedAt,
			&c.BalancesFrom, &c.BalancesTo, &c.StakedFrom, &c.StakedTo)
	if errors.Is(err, pgx.ErrNoRows) {
		writeJSON(w, http.StatusOK, map[string]any{"conversion": nil})
		return
	}
	if err != nil {
		serverError(w, err, "coin switch")
		return
	}
	for _, p := range []*string{&c.BalancesFrom, &c.BalancesTo, &c.StakedFrom, &c.StakedTo} {
		*p = trimZeros(*p)
	}
	writeJSON(w, http.StatusOK, map[string]any{"conversion": c})
}
