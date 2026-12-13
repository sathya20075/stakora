// Command bdxgate is the only way into the deposit wallet.
//
// beldex-wallet-rpc runs inside the same container, bound to 127.0.0.1, holding
// a VIEW-ONLY wallet (it can see incoming BDX but can never spend). bdxgate sits
// in front of it on Railway's private network and:
//
//   - requires a bearer token (BDX_GATE_TOKEN), compared in constant time;
//   - forwards only POST /json_rpc with a small allowlist of read-only methods
//     (plus create_address, which only derives a new receiving address);
//   - refuses everything else, so the API service can never ask the wallet for
//     its keys (query_key), change wallets, or call any other method.
package main

import (
	"bytes"
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"
)

// allowed lists the wallet RPC methods the API may call.
var allowed = map[string]bool{
	"get_height":           true, // wallet's scanned height
	"get_address":          true, // look up an existing subaddress
	"create_address":       true, // new receiving subaddress for a user
	"get_transfers":        true, // incoming transfers + confirmations
	"get_transfer_by_txid": true, // re-check one transfer
}

const maxBody = 64 << 10

func main() {
	slog.SetDefault(slog.New(slog.NewJSONHandler(os.Stdout, nil)))
	token := os.Getenv("BDX_GATE_TOKEN")
	if len(token) < 32 {
		slog.Error("BDX_GATE_TOKEN must be set and at least 32 characters")
		os.Exit(1)
	}
	upstream := env("WALLET_RPC_URL", "http://127.0.0.1:19092/json_rpc")
	addr := env("GATE_ADDR", "[::]:"+env("PORT", "8080"))

	client := &http.Client{Timeout: 60 * time.Second}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("ok"))
	})
	mux.HandleFunc("POST /json_rpc", func(w http.ResponseWriter, r *http.Request) {
		if !authorized(r, token) {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxBody))
		if err != nil {
			http.Error(w, "body too large", http.StatusRequestEntityTooLarge)
			return
		}
		var req struct {
			Method string `json:"method"`
		}
		if err := json.Unmarshal(body, &req); err != nil || !allowed[req.Method] {
			slog.Warn("refused wallet method", "method", req.Method)
			http.Error(w, "method not allowed", http.StatusForbidden)
			return
		}
		up, err := http.NewRequestWithContext(r.Context(), http.MethodPost, upstream, bytes.NewReader(body))
		if err != nil {
			http.Error(w, "bad gateway", http.StatusBadGateway)
			return
		}
		up.Header.Set("Content-Type", "application/json")
		resp, err := client.Do(up)
		if err != nil {
			slog.Error("wallet rpc unreachable", "err", err)
			http.Error(w, "wallet unavailable", http.StatusBadGateway)
			return
		}
		defer resp.Body.Close()
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(resp.StatusCode)
		_, _ = io.Copy(w, io.LimitReader(resp.Body, 32<<20))
	})

	srv := &http.Server{Addr: addr, Handler: mux, ReadHeaderTimeout: 10 * time.Second}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	go func() {
		<-ctx.Done()
		sctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = srv.Shutdown(sctx)
	}()
	slog.Info("bdxgate listening", "addr", addr)
	if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		slog.Error("listen", "err", err)
		os.Exit(1)
	}
}

func authorized(r *http.Request, token string) bool {
	const prefix = "Bearer "
	h := r.Header.Get("Authorization")
	if len(h) <= len(prefix) || h[:len(prefix)] != prefix {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(h[len(prefix):]), []byte(token)) == 1
}

func env(k, def string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return def
}
