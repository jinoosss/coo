package bootstrap

import (
	"errors"
	"log/slog"
	"path/filepath"
	"strings"
	"testing"

	"github.com/jinoosss/coo/keeper/internal/config"
)

// stubPrivate makes makePrivate fail with err for the test.
func stubPrivate(t *testing.T, err error) {
	t.Helper()

	prev := makePrivate
	makePrivate = func(string) error { return err }

	t.Cleanup(func() { makePrivate = prev })
}

// Off the dev chain the keeper does not start on a data directory it
// cannot make private; on the dev chain it warns and goes on.
func TestOpenStore_DataDirMustBePrivateOffDev(t *testing.T) {
	stubPrivate(t, errors.New("store directory still has mode 0755"))

	cfg := config.Config{
		ChainID: "test-1", Realm: config.DefaultRealm, DataDir: filepath.Join(t.TempDir(), "data"),
	}

	db, err := openStore(cfg, slog.New(slog.DiscardHandler))
	if err == nil || !strings.Contains(err.Error(), "COO_DATA_DIR") {
		t.Fatalf("off dev: %v", err)
	}

	if db != nil {
		t.Fatal("a store was opened")
	}

	cfg.ChainID = config.DevChainID

	db, err = openStore(cfg, slog.New(slog.DiscardHandler))
	if err != nil || db == nil {
		t.Fatalf("dev: %v", err)
	}

	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
}

func TestOpenStore_PrivateDataDir(t *testing.T) {
	cfg := config.Config{
		ChainID: "test-1", Realm: config.DefaultRealm, DataDir: filepath.Join(t.TempDir(), "data"),
	}

	db, err := openStore(cfg, slog.New(slog.DiscardHandler))
	if err != nil {
		t.Fatal(err)
	}

	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
}
