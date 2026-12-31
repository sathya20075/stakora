package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"makeadeal/internal/api"
	"makeadeal/internal/config"
	"makeadeal/internal/db"
)

func main() {
	promote := flag.String("promote-admin", "", "promote the user with this email to admin, then exit")
	create := flag.String("create-admin", "", "create (or promote + reset) an admin with this email and a random password, print it, then exit")
	flag.Parse()

	slog.SetDefault(slog.New(slog.NewJSONHandler(os.Stdout, nil)))

	cfg, err := config.Load()
	if err != nil {
		slog.Error("config", "err", err)
		os.Exit(1)
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	pool, err := db.Connect(ctx, cfg.DatabaseURL, cfg.DBMaxConns)
	if err != nil {
		slog.Error("database", "err", err)
		os.Exit(1)
	}
	defer pool.Close()

	if err := db.Migrate(ctx, pool); err != nil {
		slog.Error("migrate", "err", err)
		os.Exit(1)
	}

	if *promote != "" {
		tag, err := pool.Exec(ctx, `UPDATE users SET role = 'admin' WHERE email = $1 AND role = 'user'`, strings.ToLower(strings.TrimSpace(*promote)))
		if err != nil || tag.RowsAffected() == 0 {
			slog.Error("promote-admin failed (user not found, or 2 admins already exist)", "email", *promote, "err", err)
			os.Exit(1)
		}
		slog.Info("user promoted to admin", "email", *promote)
		return
	}

	if *create != "" {
		username, password, cryptoID, err := createAdmin(ctx, pool, *create)
		if err != nil {
			slog.Error("create-admin failed", "email", *create, "err", err)
			os.Exit(1)
		}
		// Printed once to the operator's terminal only; it is never logged or stored in clear.
		fmt.Printf("\nAdmin ready\n  email:     %s\n  username:  %s\n  crypto ID: %s\n  password:  %s\n\n",
			strings.ToLower(strings.TrimSpace(*create)), username, cryptoID, password)
		return
	}

	srv, err := api.New(cfg, pool)
	if err != nil {
		slog.Error("init server", "err", err)
		os.Exit(1)
	}

	srv.PromoteBootstrapAdmins(ctx)
	srv.PromoteSuperAdmin(ctx)
	go srv.RunMaintenance(ctx)
	go srv.RunMatchingSchedule(ctx)
	go srv.RunRewardSchedule(ctx)
	go srv.RunChainDeposits(ctx)

	httpSrv := &http.Server{
		Addr:              ":" + cfg.Port,
		Handler:           srv.Routes(),
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      45 * time.Second,
		IdleTimeout:       60 * time.Second,
		MaxHeaderBytes:    1 << 20,
	}

	go func() {
		slog.Info("listening", "addr", httpSrv.Addr, "env", cfg.Env)
		if err := httpSrv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			slog.Error("server", "err", err)
			stop()
		}
	}()

	<-ctx.Done()
	slog.Info("shutting down")
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	_ = httpSrv.Shutdown(shutdownCtx)
}
