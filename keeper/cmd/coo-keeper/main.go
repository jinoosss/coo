// Command coo-keeper submits Coo link claims on behalf of recipients so
// they never need gas: the realm pays the keeper each campaign's claim fee
// (when the keeper account holds the keeper role). It also gatekeeps shared QR campaigns and
// indexes the realm events for the dashboard (HTTP API and SSE). Settings: COO_* environment variables
// (docs/interfaces.md).
package main

import (
	"context"
	"fmt"
	"log/slog"
	"os"
	"os/signal"
	"strings"
	"syscall"

	"github.com/jinoosss/coo/keeper/internal/bootstrap"
	"github.com/jinoosss/coo/keeper/internal/config"
	"github.com/jinoosss/coo/keeper/internal/domain"
)

func main() {
	os.Exit(run())
}

// run returns the process exit code so deferred cleanup runs before exit.
func run() int {
	cfg, err := config.Load()
	if err != nil {
		fmt.Fprintln(os.Stderr, "config:", err)

		return 2
	}

	level, levelErr := parseLevel(cfg.LogLevel)
	log := slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: level, ReplaceAttr: redactAttr}))

	if levelErr != nil {
		log.Warn("invalid COO_LOG_LEVEL; using info", "err", levelErr)
	}

	for _, w := range cfg.Warnings {
		log.Warn("unsafe setting, allowed on the dev chain only", "problem", w)
	}

	for _, n := range cfg.Notices {
		log.Warn("config", "notice", n)
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	if err := bootstrap.Run(ctx, cfg, log); err != nil {
		log.Error("coo keeper failed", "err", err)

		return 1
	}

	return 0
}

// redactAttr cuts URLs in logged errors and strings down to their host:
// RPC, indexer and webhook URLs may carry API keys or tokens.
func redactAttr(_ []string, a slog.Attr) slog.Attr {
	switch a.Value.Kind() {
	case slog.KindString:
		if s := a.Value.String(); strings.Contains(s, "://") {
			return slog.String(a.Key, domain.Redact(s))
		}
	case slog.KindAny:
		if err, ok := a.Value.Any().(error); ok {
			return slog.String(a.Key, domain.Redact(err.Error()))
		}
	default:
	}

	return a
}

// parseLevel parses a slog level name; an invalid one falls back to info.
func parseLevel(s string) (slog.Level, error) {
	var level slog.Level
	if err := level.UnmarshalText([]byte(s)); err != nil {
		return slog.LevelInfo, err
	}

	return level, nil
}
