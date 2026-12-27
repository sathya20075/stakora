package api

import (
	"net/http"
	"strings"
	"time"
)

// ---------- Admin transaction reports ----------
//
// Every member's coin movements (the ledger) added up per day, month or year
// for each balance: Exchange, Earning and Monthly Returns. Days are India time.
// Movements between balances or members appear on both sides: once as
// incoming, once as outgoing. History from before the switch to SOL is a
// separate line in its own coin.

var reportPeriods = map[string]bool{"day": true, "month": true, "year": true}

type reportRow struct {
	Period  string `db:"period" json:"period"` // first day of the period
	Asset   string `db:"asset" json:"asset"`
	Bucket  string `db:"bucket" json:"bucket"`
	In      string `db:"total_in" json:"in"`
	Out     string `db:"total_out" json:"out"`
	Net     string `db:"net" json:"net"`
	Entries int    `db:"entries" json:"entries"`
}

// reportFilter is the WHERE clause shared by the report and its entries:
// $1 balance, $2 from, $3 to, $4 search, $5 search as a LIKE pattern.
const reportFilter = `($1 = 'all' OR l.bucket = $1)
	  AND ($2::date IS NULL OR l.created_at >= $2::date::timestamp AT TIME ZONE 'Asia/Kolkata')
	  AND ($3::date IS NULL OR l.created_at < ($3::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')
	  AND ($4 = '' OR u.full_name ILIKE $5 OR u.username ILIKE $5 OR u.email ILIKE $5 OR u.crypto_id ILIKE $5)`

// reportArgs reads the shared filter; ok is false once an error was written.
func reportArgs(w http.ResponseWriter, r *http.Request) (args []any, dates [2]*string, ok bool) {
	qs := r.URL.Query()
	bucket := qs.Get("bucket")
	if bucket == "" {
		bucket = "all"
	}
	if bucket != "all" && bucketColumn(bucket) == "" {
		writeError(w, http.StatusBadRequest, "bucket must be all, exchange, earning or returns")
		return nil, dates, false
	}
	dates, ok = dateRange(w, r)
	if !ok {
		return nil, dates, false
	}
	q := strings.TrimPrefix(strings.TrimSpace(qs.Get("q")), "@")
	if len(q) > 100 {
		q = strings.ToValidUTF8(q[:100], "")
	}
	return []any{bucket, dates[0], dates[1], q, "%" + escapeLike(q) + "%"}, dates, true
}

// dateRange reads ?from= and ?to= (YYYY-MM-DD, both optional).
func dateRange(w http.ResponseWriter, r *http.Request) (dates [2]*string, ok bool) {
	for i, k := range []string{"from", "to"} {
		if v := r.URL.Query().Get(k); v != "" {
			if _, err := time.Parse("2006-01-02", v); err != nil {
				writeError(w, http.StatusBadRequest, k+" must be a date like 2026-12-31")
				return dates, false
			}
			dates[i] = &v
		}
	}
	return dates, true
}

// handleAdminReport: GET /api/admin/reports?period=day|month|year&bucket=&from=&to=&q=
// Without dates: the last 30 days, the last 12 months, or every year.
func (s *Server) handleAdminReport(w http.ResponseWriter, r *http.Request) {
	period := r.URL.Query().Get("period")
	if period == "" {
		period = "day"
	}
	if !reportPeriods[period] {
		writeError(w, http.StatusBadRequest, "period must be day, month or year")
		return
	}
	args, dates, ok := reportArgs(w, r)
	if !ok {
		return
	}
	if dates[0] == nil && dates[1] == nil && period != "year" {
		now := time.Now().In(indiaTime)
		from := now.AddDate(0, 0, -29)
		if period == "month" {
			from = time.Date(now.Year(), now.Month()-11, 1, 0, 0, 0, 0, indiaTime)
		}
		v := from.Format("2006-01-02")
		dates[0], args[1] = &v, &v
	}
	rows, err := queryList[reportRow](r.Context(), s.db, `
		SELECT to_char(date_trunc($6, l.created_at AT TIME ZONE 'Asia/Kolkata'), 'YYYY-MM-DD') AS period, l.asset, l.bucket,
		       trim_scale(COALESCE(SUM(l.amount) FILTER (WHERE l.amount > 0), 0))::text AS total_in,
		       trim_scale(COALESCE(-SUM(l.amount) FILTER (WHERE l.amount < 0), 0))::text AS total_out,
		       trim_scale(SUM(l.amount))::text AS net, count(*)::int AS entries
		FROM ledger l JOIN users u ON u.id = l.user_id
		WHERE `+reportFilter+`
		GROUP BY 1, 2, 3 ORDER BY 1 DESC, l.asset DESC, l.bucket`, append(args, period)...)
	if err != nil {
		serverError(w, err, "transaction report")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"rows": rows, "period": period, "from": dates[0], "to": dates[1], "coin_symbol": coinSymbol,
	})
}

type reportEntryRow struct {
	summaryRow
	UserName string  `db:"user_name" json:"user_name"`
	Username *string `db:"username" json:"username"`
	CryptoID *string `db:"crypto_id" json:"crypto_id"`
	Email    string  `db:"email" json:"email"`
}

// handleAdminReportEntries: GET /api/admin/reports/entries?bucket=&from=&to=&q=&limit=&offset=
// The single movements behind a report; limit=all for a download.
func (s *Server) handleAdminReportEntries(w http.ResponseWriter, r *http.Request) {
	args, _, ok := reportArgs(w, r)
	if !ok {
		return
	}
	limit, offset := exportPagination(r)
	list, err := queryList[reportEntryRow](r.Context(), s.db, `
		SELECT `+summaryCols+`, u.full_name AS user_name, u.username, u.crypto_id, u.email
		`+summaryJoins+`
		JOIN users u ON u.id = l.user_id
		WHERE `+reportFilter+`
		ORDER BY l.created_at DESC, l.id DESC LIMIT $6 OFFSET $7`, append(args, limit, offset)...)
	if err != nil {
		serverError(w, err, "report entries")
		return
	}
	var count int
	if err := s.db.QueryRow(r.Context(), `SELECT count(*) FROM ledger l JOIN users u ON u.id = l.user_id WHERE `+reportFilter, args...).Scan(&count); err != nil {
		serverError(w, err, "report count")
		return
	}
	for i := range list {
		list[i].Amount = trimZeros(list[i].Amount)
	}
	writeJSON(w, http.StatusOK, map[string]any{"entries": list, "count": count, "coin_symbol": coinSymbol})
}

// exportPagination is pagination, plus limit=all for a CSV or Excel download.
func exportPagination(r *http.Request) (limit, offset int) {
	if r.URL.Query().Get("limit") == "all" {
		return maxExportRows, 0
	}
	return pagination(r)
}

const maxExportRows = 100000
