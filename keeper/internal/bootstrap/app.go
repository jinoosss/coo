// Package bootstrap wires config, adapters and the HTTP server.
package bootstrap

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"math/big"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/jinoosss/coo/keeper/internal/adapter/alert"
	"github.com/jinoosss/coo/keeper/internal/adapter/gno"
	"github.com/jinoosss/coo/keeper/internal/adapter/httpapi"
	"github.com/jinoosss/coo/keeper/internal/adapter/store"
	"github.com/jinoosss/coo/keeper/internal/adapter/turnstile"
	"github.com/jinoosss/coo/keeper/internal/adapter/txindexer"
	"github.com/jinoosss/coo/keeper/internal/config"
	"github.com/jinoosss/coo/keeper/internal/domain"
	"github.com/jinoosss/coo/keeper/internal/port"
	"github.com/jinoosss/coo/keeper/internal/service"
)

// Run serves the keeper until ctx is cancelled.
func Run(ctx context.Context, cfg config.Config, log *slog.Logger) error {
	rpc := gno.NewRPC(cfg.RPCURL)
	reader := gno.NewReader(rpc, cfg.Realm)

	keeperAddr, err := gno.KeeperAddress(cfg.Mnemonic)
	if err != nil {
		return fmt.Errorf("keeper key: %w", err)
	}

	// The submitter's worker reports every on-chain outcome to the failure
	// budget itself, whether or not the requester still waits.
	failures := service.NewFailureBudget(service.FailureOptions{
		Window: cfg.FailWindow, PerCampaign: cfg.FailPerCampaign, PerCreator: cfg.FailPerCreator,
		Cooldown: cfg.FailCooldown, BreakerWindow: cfg.BreakerWindow, BreakerFailures: cfg.BreakerFailures,
		BreakerRatio: cfg.BreakerRatio, BreakerPause: cfg.BreakerPause,
		Alerter: alerter(cfg.AlertWebhookURL), Address: keeperAddr, Label: cfg.ChainID, Log: log,
	})

	monitor := service.NewBalanceMonitor(reader, service.MonitorOptions{
		Address: keeperAddr, MinBalance: cfg.MinBalance, Interval: cfg.BalanceInterval,
		FailAfter: cfg.BalanceFailAfter, FailClosed: cfg.ChainID != config.DevChainID,
		Label: cfg.ChainID, Log: log, Alerter: alerter(cfg.AlertWebhookURL),
	})

	// New claims ask the relay on arrival, and the submitter asks it again
	// as each claim leaves the queue. Without the keeper role, or above the
	// gas price cap, queued claims wait.
	relay := service.NewRelay(service.RelayOptions{
		Address: keeperAddr, Roles: reader, RoleInterval: cfg.RoleInterval,
		Gas: reader, GasInterval: cfg.GasPriceInterval, MaxGasPrice: cfg.MaxGasPrice,
		Balance: monitor, Failures: failures, ClaimEndMargin: cfg.ClaimEndMargin,
		Alerter: alerter(cfg.AlertWebhookURL), Label: cfg.ChainID, Log: log,
	})

	sub, err := gno.NewSubmitter(gno.SubmitterOptions{
		RPCURL: cfg.RPCURL, ChainID: cfg.ChainID, Mnemonic: cfg.Mnemonic, Realm: cfg.Realm,
		GasWanted: cfg.GasWanted, GasWantedToken: cfg.GasWantedGRC,
		GasFee: cfg.GasFee, MaxGasPrice: cfg.MaxGasPrice, MaxDeposit: cfg.MaxDeposit,
		MaxBatch: cfg.BatchMax, Outcomes: failures, Gate: relay, Log: log,
	})
	if err != nil {
		return fmt.Errorf("keeper key: %w", err)
	}

	relay.OnClear(sub.Wake)

	if chainErr := checkChain(ctx, reader, cfg.ChainID, log); chainErr != nil {
		return stopped(ctx, chainErr)
	}

	// The first checks run before serving; Run repeats them.
	relay.CheckRole(ctx)
	relay.CheckGas(ctx)

	db, err := openStore(cfg, log)
	if err != nil {
		return err
	}

	// Background workers stop before the store closes (defers run last in,
	// first out: stop, wait, then close).
	var wg sync.WaitGroup

	if db != nil {
		defer func() {
			if closeErr := db.Close(); closeErr != nil {
				log.Error("closing the store failed", "err", closeErr)
			}
		}()
	}

	defer wg.Wait()

	ctx, stop := context.WithCancel(ctx)
	defer stop()

	go monitor.Run(ctx)
	go relay.Run(ctx)

	guard, err := newGuard(cfg, db)
	if err != nil {
		return err
	}

	deps := httpapi.Deps{
		Claims: service.NewClaims(service.Options{
			ChainID: cfg.ChainID, Realm: cfg.Realm, RealmAddress: gno.RealmAddress(cfg.Realm),
			MinClaimFee: cfg.MinClaimFee, Assets: cfg.AssetAllowlist, Failures: failures, Relay: relay,
			LookupTTL: lookupTTL,
		}, reader, sub, guard, nil),
		Health: monitor, Relay: relay, Log: log, CORSOrigins: cfg.CORSOrigins, ClaimTimeout: cfg.ClaimTimeout,
		MaxStreams: cfg.MaxStreams, MaxStreamsPerIP: cfg.MaxStreamsPerIP, WideFactor: cfg.IPv6WideFactor,
		Limiter:     httpapi.NewRateLimiter(cfg.RateLimit, cfg.RateWindow, cfg.IPv6WideFactor),
		ReadLimiter: httpapi.NewRateLimiter(cfg.ReadRateLimit, cfg.RateWindow, cfg.IPv6WideFactor),
		IPs: httpapi.ClientIPs{
			TrustProxy: cfg.TrustProxy, Proxies: cfg.TrustedProxies, Header: cfg.ClientIPHeader,
		},
	}
	if cfg.Indexer {
		ix, err := newIndexer(ctx, cfg, rpc, db, log)
		if err != nil {
			return stopped(ctx, err)
		}

		wg.Go(func() { ix.Run(ctx) })

		deps.Events = ix
	}

	// Shutdown ends the event streams (they never end on their own) and
	// waits for the claims in flight.
	streamsDone := make(chan struct{})
	deps.Done = streamsDone

	handler := httpapi.NewHandler(deps)
	// No WriteTimeout: event streams stay open; claims are bounded by
	// ClaimTimeout instead.
	srv := &http.Server{
		Addr: cfg.Addr, Handler: handler, ReadHeaderTimeout: 10 * time.Second, ReadTimeout: 30 * time.Second,
		IdleTimeout: 2 * time.Minute, MaxHeaderBytes: 64 << 10,
	}
	srv.RegisterOnShutdown(func() { close(streamsDone) })

	errc := make(chan error, 1)

	go func() { errc <- srv.ListenAndServe() }()

	log.Info("coo keeper listening", "addr", cfg.Addr, "keeper", sub.Address(), "chain", cfg.ChainID,
		"realm", cfg.Realm, "rpc", domain.Redact(cfg.RPCURL), "minClaimFee", cfg.MinClaimFee, "minBalance", cfg.MinBalance,
		"balanceFailures", cfg.BalanceFailAfter,
		"assets", assetsLabel(cfg.AssetAllowlist), "maxGasPrice", ratLabel(cfg.MaxGasPrice),
		"batchMax", cfg.BatchMax, "maxDeposit", depositLabel(cfg.MaxDeposit), "claimEndMargin", cfg.ClaimEndMargin,
		"roleInterval", cfg.RoleInterval, "gasPriceInterval", cfg.GasPriceInterval,
		"failPerCampaign", cfg.FailPerCampaign, "failPerCreator", cfg.FailPerCreator,
		"breakerFailures", cfg.BreakerFailures,
		"shared", cfg.Shared, "indexer", cfg.Indexer, "indexSource", cfg.IndexSource, "turnstile", cfg.TurnstileSecret != "",
		"challengeBindIP", cfg.ChallengeBindIP, "trustProxy", cfg.TrustProxy, "trustedProxies", len(cfg.TrustedProxies),
		"clientIPHeader", cfg.ClientIPHeader,
		"dataDir", cfg.DataDir)

	select {
	case err := <-errc:
		if errors.Is(err, http.ErrServerClosed) {
			return nil
		}

		return err
	case <-ctx.Done():
	}

	return shutdown(srv, cfg.ClaimTimeout, log)
}

// lookupTTL is how long claim checks reuse a campaign read or a link not
// found (service.Options.LookupTTL).
const lookupTTL = 3 * time.Second

// maxDrain bounds how long a stopping keeper waits for claims in flight.
const maxDrain = 30 * time.Second

// shutdown stops accepting requests, ends the event streams and waits for
// the claims in flight (up to the claim timeout, at most maxDrain). A claim
// still running after that loses its connection: its transaction, if
// already sent, may still land, and the claim page reads the outcome from
// the chain.
func shutdown(srv *http.Server, claimTimeout time.Duration, log *slog.Logger) error {
	drain := min(claimTimeout+time.Second, maxDrain)
	log.Info("shutting down: event streams end, claims in flight get up to " + drain.String())

	ctx, cancel := context.WithTimeout(context.Background(), drain)
	defer cancel()

	if err := srv.Shutdown(ctx); err != nil {
		log.Warn("claims still in flight at shutdown; closing their connections", "err", err)

		return srv.Close()
	}

	return nil
}

// newIndexer builds the event indexer on the configured source.
func newIndexer(
	ctx context.Context, cfg config.Config, rpc *gno.RPC, db *store.Pebble, log *slog.Logger,
) (*service.Indexer, error) {
	o := service.IndexerOptions{
		Realm: cfg.Realm, Interval: cfg.IndexInterval, Backfill: cfg.IndexBackfill, ResetAfter: cfg.IndexResetAfter,
		Retention: cfg.EventRetention, Log: log,
	}
	if db != nil {
		o.Store = db
	}

	if cfg.IndexSource != config.IndexSourceTxIndexer {
		return service.NewIndexer(gno.NewBlocks(rpc), o), nil
	}

	tx, err := txindexer.New(cfg.TxIndexerURL)
	if err != nil {
		return nil, err
	}
	// Each poll is one query filtered by the realm, so the backfill fits in
	// a few polls even on a busy chain.
	o.MaxBlocksPerTick = 10_000
	// An indexer of another network would silently yield no events.
	err = awaitCheck(ctx, log, cfg.ChainID, "tx-indexer "+tx.Endpoint(), 10*time.Second,
		func(ctx context.Context) error {
			got, idxErr := tx.ChainID(ctx)
			if idxErr != nil {
				return idxErr
			}

			if got != cfg.ChainID {
				return mismatch(cfg.ChainID, "the tx-indexer at "+tx.Endpoint(), got)
			}

			log.Info("indexing events from tx-indexer", "url", tx.Endpoint())

			return nil
		})
	if err != nil {
		return nil, err
	}

	return service.NewRangeIndexer(tx, o), nil
}

// newGuard builds the shared-link bot checks; nil when COO_SHARED is off.
func newGuard(cfg config.Config, db *store.Pebble) (*service.SharedGuard, error) {
	if !cfg.Shared {
		return nil, nil //nolint:nilnil // shared links are refused without a guard
	}

	opts := service.GuardOptions{
		Secret: []byte(cfg.ChallengeSecret), Bits: cfg.PowBits,
		PerIPLimit: cfg.SharedPerIP, PerIPWindow: cfg.SharedIPWindow, WideFactor: cfg.IPv6WideFactor,
		CaptchaSiteKey: cfg.TurnstileSiteKey,
		BindIP:         cfg.ChallengeBindIP,
	}
	if v := turnstile.New(cfg.TurnstileSecret, cfg.TurnstileHostnames); v != nil {
		opts.Captcha = v
	}

	if db != nil {
		opts.Store = db
		// A stored secret keeps issued challenges valid across restarts.
		if len(opts.Secret) == 0 {
			secret, err := db.Secret()
			if err != nil {
				return nil, fmt.Errorf("challenge secret: %w", err)
			}

			opts.Secret = secret
		}
	}

	return service.NewSharedGuard(opts)
}

// makePrivate makes the data directory private to this user
// (store.MakePrivate; a variable for tests).
var makePrivate = store.MakePrivate

// openStore opens the store of COO_DATA_DIR and binds it to the chain and
// realm; nil without a data dir.
func openStore(cfg config.Config, log *slog.Logger) (*store.Pebble, error) {
	if cfg.DataDir == "" {
		log.Info("no COO_DATA_DIR: indexed events and bot checks are kept in memory only")

		return nil, nil //nolint:nilnil // no store is a valid setup
	}

	// The store holds the challenge secret: off the dev chain the keeper
	// does not start on a directory others can read.
	if err := makePrivate(cfg.DataDir); err != nil {
		if cfg.ChainID != config.DevChainID {
			return nil, fmt.Errorf("COO_DATA_DIR: %w", err)
		}

		log.Warn("COO_DATA_DIR could not be made private to this user; continuing on the dev chain",
			"dir", cfg.DataDir, "err", err)
	}

	db, err := store.Open(cfg.DataDir, log)
	if err != nil {
		return nil, err
	}

	reset, err := db.Bind(cfg.ChainID, cfg.Realm)
	if err != nil {
		return nil, errors.Join(fmt.Errorf("store: %w", err), db.Close())
	}

	if reset {
		log.Warn("store held another chain or realm; its indexed events were dropped",
			"chain", cfg.ChainID, "realm", cfg.Realm)
	}

	return db, nil
}

// alerter avoids a typed-nil interface when no webhook is configured.
func alerter(url string) port.Alerter {
	if w := alert.NewWebhook(url); w != nil {
		return w
	}

	return nil
}

// checkChain fails when the realm reports another chain id: every claim
// signed for the wrong chain would fail. Until the realm answers, the dev
// chain only warns; any other chain retries (awaitCheck).
func checkChain(ctx context.Context, reader *gno.Reader, want string, log *slog.Logger) error {
	return awaitCheck(ctx, log, want, "coo realm", 5*time.Second, func(ctx context.Context) error {
		got, err := reader.ChainID(ctx)
		if err != nil {
			return err
		}

		if got != want {
			return mismatch(want, "the realm", got)
		}

		return nil
	})
}

// stopped turns a startup interrupted by shutdown into a clean stop.
func stopped(ctx context.Context, err error) error {
	if ctx.Err() != nil && errors.Is(err, ctx.Err()) {
		return nil
	}

	return err
}

// assetsLabel logs the asset allowlist ("all" when unset).
func assetsLabel(assets []string) string {
	if len(assets) == 0 {
		return "all"
	}

	return "ugnot," + strings.Join(assets, ",")
}

// ratLabel logs the gas price cap ("none" when unset).
func ratLabel(r *big.Rat) string {
	if r == nil {
		return "none"
	}

	return r.RatString() + "ugnot/1000gas"
}

// depositLabel logs the storage deposit cap ("chain default" when unset).
func depositLabel(d string) string {
	if d == "" {
		return "chain default"
	}

	return d
}
