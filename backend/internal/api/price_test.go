package api

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestPriceFeed(t *testing.T) {
	status, body := http.StatusOK, `{"code":"200000","data":{"price":"0.07085","time":0}}`
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(status)
		_, _ = w.Write([]byte(body))
	}))
	defer srv.Close()
	f := &priceFeed{client: srv.Client(), url: srv.URL}
	ctx := context.Background()

	q, err := f.quote(ctx)
	if err != nil || q.Price != "0.07085" {
		t.Fatalf("first quote = %+v, %v", q, err)
	}

	// KuCoin down: a price from the last few minutes is still used.
	status = http.StatusBadGateway
	f.last.FetchedAt = time.Now().Add(-2 * time.Minute)
	if q, err := f.quote(ctx); err != nil || q.Price != "0.07085" {
		t.Fatalf("recent cached quote = %+v, %v", q, err)
	}

	// KuCoin down and the last price is too old: refuse.
	f.last.FetchedAt = time.Now().Add(-10 * time.Minute)
	if _, err := f.quote(ctx); !errors.Is(err, errPriceUnavailable) {
		t.Fatalf("stale quote err = %v, want errPriceUnavailable", err)
	}

	// Garbage or zero prices are rejected.
	for _, b := range []string{`{"code":"200000","data":{"price":"0"}}`, `{"code":"400100","data":null}`, `{"code":"200000","data":{"price":"-1"}}`, `not json`} {
		status, body = http.StatusOK, b
		f.last = priceQuote{}
		if _, err := f.quote(ctx); err == nil {
			t.Fatalf("body %s: expected an error", b)
		}
	}
}
