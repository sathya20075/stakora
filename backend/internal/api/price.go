package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"sync"
	"time"
)

// ---------- Live SOL/USDT price (KuCoin) ----------
//
// Packages are priced in USDT. When a user stakes or requests a deposit, the
// coins needed are the USDT price divided by the live SOL/USDT price on KuCoin,
// rounded UP to 8 decimals. The price is cached briefly; if KuCoin cannot be
// reached and the last good price is too old, staking is refused rather than
// using a stale rate.

const (
	quoteCurrency  = "USDT"
	kucoinPriceURL = "https://api.kucoin.com/api/v1/market/orderbook/level1?symbol=" + coinSymbol + "-" + quoteCurrency
	priceFreshFor  = 30 * time.Second // reuse a price this long before asking again
	priceStaleAt   = 5 * time.Minute  // never use a price older than this
	// A stake request is refused if the BDX quantity the user confirmed is more
	// than this far from the quantity at the current price (in basis points).
	maxQuoteDriftBps = 100 // 1 %
)

var priceRe = regexp.MustCompile(`^\d{1,12}(\.\d{1,12})?$`)

type priceQuote struct {
	Price     string    `json:"price"` // USDT per coin
	FetchedAt time.Time `json:"fetched_at"`
	Source    string    `json:"source"`
	Pair      string    `json:"pair"`
}

type priceFeed struct {
	mu     sync.Mutex
	last   priceQuote
	client *http.Client
	url    string
}

var bdxPrice = &priceFeed{client: &http.Client{Timeout: 5 * time.Second}, url: kucoinPriceURL}

var errPriceUnavailable = errors.New("the live " + coinSymbol + "/" + quoteCurrency + " price is unavailable right now; please try again in a minute")

// quote returns a recent coin/USDT price.
func (p *priceFeed) quote(ctx context.Context) (priceQuote, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.last.Price != "" && time.Since(p.last.FetchedAt) < priceFreshFor {
		return p.last, nil
	}
	q, err := p.fetch(ctx)
	if err == nil {
		p.last = q
		return q, nil
	}
	if p.last.Price != "" && time.Since(p.last.FetchedAt) < priceStaleAt {
		return p.last, nil // KuCoin hiccup: a price from the last few minutes is still fine
	}
	return priceQuote{}, fmt.Errorf("%w (%v)", errPriceUnavailable, err)
}

// lastKnown returns the last price seen, however old, and asks KuCoin only if
// there has been none since the server started. For display estimates.
func (p *priceFeed) lastKnown(ctx context.Context) (priceQuote, error) {
	p.mu.Lock()
	last := p.last
	p.mu.Unlock()
	if last.Price != "" {
		return last, nil
	}
	return p.quote(ctx)
}

func (p *priceFeed) fetch(ctx context.Context) (priceQuote, error) {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, p.url, nil)
	if err != nil {
		return priceQuote{}, err
	}
	res, err := p.client.Do(req)
	if err != nil {
		return priceQuote{}, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return priceQuote{}, fmt.Errorf("kucoin status %d", res.StatusCode)
	}
	var body struct {
		Code string `json:"code"`
		Data *struct {
			Price string `json:"price"`
			Time  int64  `json:"time"`
		} `json:"data"`
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, 64<<10)).Decode(&body); err != nil {
		return priceQuote{}, err
	}
	if body.Code != "200000" || body.Data == nil || !priceRe.MatchString(body.Data.Price) || !positiveAmount(trimZeros(body.Data.Price)) {
		return priceQuote{}, errors.New("kucoin returned no usable price")
	}
	at := time.Now()
	if body.Data.Time > 0 {
		at = time.UnixMilli(body.Data.Time)
	}
	return priceQuote{Price: body.Data.Price, FetchedAt: at, Source: "KuCoin", Pair: coinSymbol + "-" + quoteCurrency}, nil
}

// bdxForUSDT is the BDX needed for usdt at price, rounded UP to 8 decimals.
func bdxForUSDT(ctx context.Context, q dbtx, usdt, price string) (string, error) {
	var bdx string
	err := q.QueryRow(ctx, `SELECT (CEIL($1::numeric / $2::numeric * 100000000) / 100000000)::numeric(36, 8)::text`,
		usdt, price).Scan(&bdx)
	return bdx, err
}

// quoteDrifted reports whether the BDX quantity the user confirmed differs from
// the current one by more than maxQuoteDriftBps.
func quoteDrifted(ctx context.Context, q dbtx, confirmed, current string) (bool, error) {
	var drifted bool
	err := q.QueryRow(ctx, `SELECT abs($1::numeric - $2::numeric) * 10000 > $2::numeric * $3`,
		confirmed, current, maxQuoteDriftBps).Scan(&drifted)
	return drifted, err
}

// handleBDXPrice: GET /api/rates/bdx-usdt
func (s *Server) handleBDXPrice(w http.ResponseWriter, r *http.Request) {
	q, err := bdxPrice.quote(r.Context())
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, errPriceUnavailable.Error())
		return
	}
	writeJSON(w, http.StatusOK, q)
}

// writePriceError answers a failed price lookup.
func writePriceError(w http.ResponseWriter, err error) {
	if errors.Is(err, errPriceUnavailable) {
		writeError(w, http.StatusServiceUnavailable, errPriceUnavailable.Error())
		return
	}
	serverError(w, err, "price")
}
