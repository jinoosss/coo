package bootstrap

import (
	"context"
	"errors"
	"log/slog"
	"testing"
	"time"
)

var errDown = errors.New("connection refused")

func fastBackoff(t *testing.T) {
	t.Helper()

	prev, prevMax := startupBackoff, maxStartupBackoff
	startupBackoff, maxStartupBackoff = time.Millisecond, 4*time.Millisecond

	t.Cleanup(func() { startupBackoff, maxStartupBackoff = prev, prevMax })
}

// Off the dev chain an endpoint that does not answer is retried until it
// does.
func TestAwaitCheck_RetriesOffDev(t *testing.T) {
	fastBackoff(t)

	calls := 0

	err := awaitCheck(context.Background(), slog.New(slog.DiscardHandler), "test11", "realm", time.Second,
		func(context.Context) error {
			calls++
			if calls < 4 {
				return errDown
			}

			return nil
		})
	if err != nil || calls != 4 {
		t.Fatalf("err %v after %d calls", err, calls)
	}
}

// A chain mismatch fails at once, on any chain.
func TestAwaitCheck_MismatchFailsAtOnce(t *testing.T) {
	for _, chain := range []string{"dev", "test11"} {
		calls := 0

		err := awaitCheck(context.Background(), slog.New(slog.DiscardHandler), chain, "realm", time.Second,
			func(context.Context) error {
				calls++

				return mismatch(chain, "the realm", "other")
			})
		if !errors.Is(err, errChainMismatch) || calls != 1 {
			t.Fatalf("%s: err %v after %d calls", chain, err, calls)
		}
	}
}

// The dev chain only warns about an endpoint that does not answer.
func TestAwaitCheck_DevChainWarnsOnce(t *testing.T) {
	calls := 0

	err := awaitCheck(context.Background(), slog.New(slog.DiscardHandler), "dev", "realm", time.Second,
		func(context.Context) error {
			calls++

			return errDown
		})
	if err != nil || calls != 1 {
		t.Fatalf("err %v after %d calls", err, calls)
	}
}

// Shutdown ends the retries, and the stop is clean.
func TestAwaitCheck_StopsOnShutdown(t *testing.T) {
	fastBackoff(t)

	ctx, cancel := context.WithCancel(context.Background())
	calls := 0

	err := awaitCheck(ctx, slog.New(slog.DiscardHandler), "test11", "realm", time.Second,
		func(context.Context) error {
			calls++
			if calls == 3 {
				cancel()
			}

			return errDown
		})
	if !errors.Is(err, context.Canceled) || stopped(ctx, err) != nil {
		t.Fatalf("err %v (stopped: %v)", err, stopped(ctx, err))
	}
}
