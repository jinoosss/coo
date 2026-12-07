package bootstrap

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/jinoosss/coo/keeper/internal/config"
)

// errChainMismatch marks a startup check that reached a node of another
// chain: retrying cannot help.
var errChainMismatch = errors.New("chain id mismatch")

// Backoff of the startup checks while their endpoint does not answer.
var (
	startupBackoff    = time.Second
	maxStartupBackoff = 30 * time.Second
)

// awaitCheck runs a startup check until it passes. A chain mismatch fails
// at once. An endpoint that does not answer is only a warning on the dev
// chain; on any other chain the check is retried with backoff, each retry
// logged, until it passes or ctx ends: a keeper must not serve claims for a
// chain it could not confirm.
func awaitCheck(
	ctx context.Context, log *slog.Logger, chainID, what string, timeout time.Duration,
	check func(context.Context) error,
) error {
	delay := startupBackoff

	for attempt := 1; ; attempt++ {
		cctx, cancel := context.WithTimeout(ctx, timeout)
		err := check(cctx)

		cancel()

		switch {
		case err == nil:
			return nil
		case errors.Is(err, errChainMismatch):
			return err
		case ctx.Err() != nil:
			return ctx.Err()
		case chainID == config.DevChainID:
			log.Warn(what+" not reachable yet; continuing on the dev chain", "err", err)

			return nil
		}

		log.Warn(what+" not reachable; retrying before serving", "attempt", attempt, "retryIn", delay, "err", err)

		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(delay):
		}

		delay = min(delay*2, maxStartupBackoff)
	}
}

// mismatch reports another chain id than want at what.
func mismatch(want, what, got string) error {
	return fmt.Errorf("%w: COO_CHAIN_ID=%q but %s reports %q", errChainMismatch, want, what, got)
}
