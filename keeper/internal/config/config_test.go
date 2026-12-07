package config

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
	"time"
)

func TestLoad_IndexSource(t *testing.T) {
	c, err := Load()
	if err != nil || c.IndexSource != IndexSourceRPC {
		t.Fatalf("default: %q %v", c.IndexSource, err)
	}

	t.Setenv("COO_INDEX_SOURCE", "txindexer")

	if _, err := Load(); err == nil || !strings.Contains(err.Error(), "COO_TX_INDEXER_URL") {
		t.Fatalf("missing url: %v", err)
	}

	t.Setenv("COO_TX_INDEXER_URL", "https://indexer.example.org")

	if c, err := Load(); err != nil || c.IndexSource != IndexSourceTxIndexer || c.TxIndexerURL == "" {
		t.Fatalf("%+v %v", c, err)
	}

	t.Setenv("COO_INDEX_SOURCE", "graphql")

	if _, err := Load(); err == nil {
		t.Fatal("unknown source accepted")
	}
}

func TestLoad_MnemonicGuard(t *testing.T) {
	t.Setenv("COO_CHAIN_ID", "test-1")
	t.Setenv("COO_SHARED", "false")

	if _, err := Load(); err == nil || !strings.Contains(err.Error(), "required") {
		t.Fatalf("missing mnemonic: %v", err)
	}

	t.Setenv("COO_KEEPER_MNEMONIC", "  "+strings.ReplaceAll(DevKeeperMnemonic, " ", "  ")+"\n")

	if _, err := Load(); err == nil || !strings.Contains(err.Error(), "public dev keeper key") {
		t.Fatalf("dev key accepted off-dev: %v", err)
	}

	// Every dev account is public, not only the keeper.
	for name, m := range devMnemonics {
		t.Setenv("COO_KEEPER_MNEMONIC", m)

		if _, err := Load(); err == nil || !strings.Contains(err.Error(), "public dev "+name+" key") {
			t.Fatalf("dev %s key accepted off-dev: %v", name, err)
		}
	}

	t.Setenv("COO_KEEPER_MNEMONIC", DevKeeperMnemonic)

	t.Setenv("COO_CHAIN_ID", "dev")

	if _, err := Load(); err != nil {
		t.Fatalf("dev chain: %v", err)
	}
}

func TestLoad_AssetAllowlistAndGasPriceCap(t *testing.T) {
	c, err := Load()
	if err != nil || c.AssetAllowlist != nil || c.MaxGasPrice == nil || c.MaxGasPrice.RatString() != "5" {
		t.Fatalf("defaults: every asset, a cap of 5: %+v %v", c, err)
	}

	t.Setenv("COO_ASSET_ALLOWLIST", " gno.land/r/demo/defi/foo20.FOO , ,gno.land/r/x/bar.BAR")
	t.Setenv("COO_MAX_GAS_PRICE", "2.5")

	c, err = Load()
	if err != nil || len(c.AssetAllowlist) != 2 || c.AssetAllowlist[1] != "gno.land/r/x/bar.BAR" {
		t.Fatalf("allowlist: %+v %v", c.AssetAllowlist, err)
	}

	if c.MaxGasPrice == nil || c.MaxGasPrice.FloatString(1) != "2.5" {
		t.Fatalf("cap: %v", c.MaxGasPrice)
	}

	t.Setenv("COO_MAX_GAS_PRICE", "0")

	if c, err = Load(); err != nil || c.MaxGasPrice != nil {
		t.Fatalf("0 means no cap: %v %v", c.MaxGasPrice, err)
	}

	for _, bad := range []string{"-1", "cheap"} {
		t.Setenv("COO_MAX_GAS_PRICE", bad)

		if _, err := Load(); err == nil {
			t.Fatalf("%q accepted", bad)
		}
	}

	// A fixed fee has no cap: it does not depend on the gas price.
	t.Setenv("COO_MAX_GAS_PRICE", "")
	t.Setenv("COO_GAS_FEE", "50000ugnot")

	if c, fixedErr := Load(); fixedErr != nil || c.MaxGasPrice != nil || len(c.Notices) != 0 {
		t.Fatalf("fixed fee: %v %v %q", c.MaxGasPrice, fixedErr, c.Notices)
	}
}

// The keeper role is checked every minute and the gas price every 10s by
// default; an interval must be above 0.
func TestLoad_RelayCheckIntervals(t *testing.T) {
	c, err := Load()
	if err != nil || c.RoleInterval != time.Minute || c.GasPriceInterval != 10*time.Second {
		t.Fatalf("defaults: %v %v %v", c.RoleInterval, c.GasPriceInterval, err)
	}

	t.Setenv("COO_ROLE_INTERVAL", "5m")
	t.Setenv("COO_GAS_PRICE_INTERVAL", "3s")

	if c, err = Load(); err != nil || c.RoleInterval != 5*time.Minute || c.GasPriceInterval != 3*time.Second {
		t.Fatalf("set: %v %v %v", c.RoleInterval, c.GasPriceInterval, err)
	}

	for _, k := range []string{"COO_ROLE_INTERVAL", "COO_GAS_PRICE_INTERVAL"} {
		for _, bad := range []string{"0s", "-1s", "often"} {
			t.Setenv(k, bad)

			if _, err := Load(); err == nil || !strings.Contains(err.Error(), k) {
				t.Fatalf("%s=%q: %v", k, bad, err)
			}
		}

		t.Setenv(k, "")
	}
}

// Three failed balance checks in a row make the balance unreadable by
// default; the count is 1..100.
func TestLoad_BalanceFailures(t *testing.T) {
	c, err := Load()
	if err != nil || c.BalanceFailAfter != 3 {
		t.Fatalf("default: %d %v", c.BalanceFailAfter, err)
	}

	t.Setenv("COO_BALANCE_FAILURES", "5")

	if c, err = Load(); err != nil || c.BalanceFailAfter != 5 {
		t.Fatalf("set: %d %v", c.BalanceFailAfter, err)
	}

	for _, bad := range []string{"0", "-1", "101", "x"} {
		t.Setenv("COO_BALANCE_FAILURES", bad)

		if _, err := Load(); err == nil || !strings.Contains(err.Error(), "COO_BALANCE_FAILURES") {
			t.Fatalf("%q: %v", bad, err)
		}
	}
}

// COO_MAX_DEPOSIT has no default: unset, Claim messages carry no cap. When
// set it must be a positive amount of ugnot.
func TestLoad_MaxDeposit(t *testing.T) {
	c, err := Load()
	if err != nil || c.MaxDeposit != "" {
		t.Fatalf("unset: %q %v", c.MaxDeposit, err)
	}

	t.Setenv("COO_MAX_DEPOSIT", " 0250000ugnot ")

	if c, err = Load(); err != nil || c.MaxDeposit != "250000ugnot" {
		t.Fatalf("set: %q %v", c.MaxDeposit, err)
	}

	bad := []string{"0ugnot", "0", "-5ugnot", "+5ugnot", "5000", "5000uatom", "1.5ugnot", "ugnot", "5 ugnot"}
	for _, bad := range bad {
		t.Setenv("COO_MAX_DEPOSIT", bad)

		if _, err := Load(); err == nil || !strings.Contains(err.Error(), "COO_MAX_DEPOSIT") {
			t.Fatalf("%q: %v", bad, err)
		}
	}
}

// Claims of a campaign ending within 30s are refused by default.
func TestLoad_ClaimEndMargin(t *testing.T) {
	if c, err := Load(); err != nil || c.ClaimEndMargin != 30*time.Second {
		t.Fatalf("default: %v %v", c.ClaimEndMargin, err)
	}

	t.Setenv("COO_CLAIM_END_MARGIN", "0s")

	if c, err := Load(); err != nil || c.ClaimEndMargin != 0 {
		t.Fatalf("off: %v %v", c.ClaimEndMargin, err)
	}

	for _, bad := range []string{"-1s", "soon"} {
		t.Setenv("COO_CLAIM_END_MARGIN", bad)

		if _, err := Load(); err == nil {
			t.Fatalf("%q accepted", bad)
		}
	}
}

// At most two claims per transaction by default; 1..50 when set.
func TestLoad_BatchMax(t *testing.T) {
	if c, err := Load(); err != nil || c.BatchMax != 2 {
		t.Fatalf("default: %d %v", c.BatchMax, err)
	}

	t.Setenv("COO_BATCH_MAX", "1")

	if c, err := Load(); err != nil || c.BatchMax != 1 {
		t.Fatalf("1: %d %v", c.BatchMax, err)
	}

	for _, bad := range []string{"0", "51", "two"} {
		t.Setenv("COO_BATCH_MAX", bad)

		if _, err := Load(); err == nil {
			t.Fatalf("%q accepted", bad)
		}
	}
}

// The refused keys follow config/dev-accounts.json.
// A fixed fee is checked at load: a malformed one would fail every claim,
// and one above COO_MIN_CLAIM_FEE loses money on each claim sent alone for
// a campaign paying that claim fee.
func TestLoad_GasFee(t *testing.T) {
	for _, bad := range []string{"1000", "1000 ugnot", "-5ugnot", "0ugnot", "+5ugnot", "1.5ugnot", "5000uatom", "Auto"} {
		t.Setenv("COO_GAS_FEE", bad)

		if _, err := Load(); err == nil || !strings.Contains(err.Error(), "COO_GAS_FEE") {
			t.Fatalf("%q: %v", bad, err)
		}
	}

	t.Setenv("COO_GAS_FEE", "30000ugnot")

	if c, err := Load(); err != nil || c.GasFee != "30000ugnot" || len(c.Notices) != 0 {
		t.Fatalf("%v %q", err, c.Notices)
	}

	// Without COO_MIN_CLAIM_FEE there is no claim fee to compare with.
	t.Setenv("COO_GAS_FEE", "1000000ugnot")

	if c, err := Load(); err != nil || len(c.Notices) != 0 || c.MinClaimFee != 0 {
		t.Fatalf("no minimum claim fee: %v %q", err, c.Notices)
	}

	// 1 GNOT per transaction: far above a 50,000 ugnot claim fee.
	t.Setenv("COO_MIN_CLAIM_FEE", "50000")
	t.Setenv("COO_MAX_GAS_PRICE", "2.5")

	c, err := Load()
	if err != nil || c.MinClaimFee != 50_000 || len(c.Notices) != 2 ||
		!strings.Contains(c.Notices[0], "COO_MIN_CLAIM_FEE=50000") {
		t.Fatalf("%v %q", err, c.Notices)
	}

	// A fixed fee within the minimum claim fee is fine.
	t.Setenv("COO_GAS_FEE", "50000ugnot")
	t.Setenv("COO_MAX_GAS_PRICE", "")

	if c, err := Load(); err != nil || len(c.Notices) != 0 {
		t.Fatalf("fee at the minimum claim fee: %v %q", err, c.Notices)
	}
}

func TestDevMnemonics_MatchDevAccounts(t *testing.T) {
	raw, err := os.ReadFile("../../../config/dev-accounts.json")
	if err != nil {
		t.Fatal(err)
	}

	var f struct {
		Accounts map[string]struct {
			Mnemonic string `json:"mnemonic"`
		} `json:"accounts"`
	}
	if err := json.Unmarshal(raw, &f); err != nil {
		t.Fatal(err)
	}

	if len(f.Accounts) != len(devMnemonics) {
		t.Fatalf("%d dev accounts, %d refused keys", len(f.Accounts), len(devMnemonics))
	}

	for name, a := range f.Accounts {
		if devAccount(a.Mnemonic) != name {
			t.Errorf("dev account %s is not refused", name)
		}
	}
}

func TestLoad_SharedNeedsTurnstileOffDev(t *testing.T) {
	t.Setenv("COO_CHAIN_ID", "test11")
	t.Setenv("COO_KEEPER_MNEMONIC", "private key words")
	t.Setenv("COO_DATA_DIR", t.TempDir())

	if _, err := Load(); err == nil || !strings.Contains(err.Error(), "COO_SHARED_ALLOW_NO_CAPTCHA") {
		t.Fatalf("shared without Turnstile: %v", err)
	}

	t.Setenv("COO_SHARED_ALLOW_NO_CAPTCHA", "true")

	if c, err := Load(); err != nil || !c.SharedAllowNoCaptcha {
		t.Fatalf("escape hatch: %v", err)
	}

	t.Setenv("COO_SHARED_ALLOW_NO_CAPTCHA", "")
	t.Setenv("COO_TURNSTILE_SECRET", "s")
	t.Setenv("COO_TURNSTILE_SITEKEY", "k")

	// Any origin and no hostnames: the Turnstile site check would be off.
	if _, err := Load(); err == nil || !strings.Contains(err.Error(), "COO_TURNSTILE_HOSTNAMES") {
		t.Fatalf("turnstile with * origins: %v", err)
	}

	t.Setenv("COO_TURNSTILE_HOSTNAMES", "claim.example")

	if _, err := Load(); err != nil {
		t.Fatalf("* origins with hostnames: %v", err)
	}

	t.Setenv("COO_TURNSTILE_HOSTNAMES", "")
	t.Setenv("COO_CORS_ORIGINS", "https://coo.example, https://www.coo.example:8443")

	c, err := Load()
	if err != nil || strings.Join(c.TurnstileHostnames, ",") != "coo.example,www.coo.example" {
		t.Fatalf("hostnames from CORS: %v %v", c.TurnstileHostnames, err)
	}

	t.Setenv("COO_TURNSTILE_HOSTNAMES", "claim.example")

	if c, err = Load(); err != nil || strings.Join(c.TurnstileHostnames, ",") != "claim.example" {
		t.Fatalf("explicit hostnames: %v %v", c.TurnstileHostnames, err)
	}

	// Host names are case-insensitive: kept lowercase.
	t.Setenv("COO_TURNSTILE_HOSTNAMES", "Claim.Example")

	if c, err = Load(); err != nil || strings.Join(c.TurnstileHostnames, ",") != "claim.example" {
		t.Fatalf("mixed-case hostnames: %v %v", c.TurnstileHostnames, err)
	}

	// "*" turns the site check off: refused off the dev chain, and never
	// mixed with host names.
	t.Setenv("COO_TURNSTILE_HOSTNAMES", "*")

	if _, err := Load(); err == nil || !strings.Contains(err.Error(), "COO_TURNSTILE_HOSTNAMES=*") {
		t.Fatalf("* hostnames off dev: %v", err)
	}

	t.Setenv("COO_TURNSTILE_HOSTNAMES", "*,claim.example")

	if _, err := Load(); err == nil || !strings.Contains(err.Error(), "cannot be combined") {
		t.Fatalf("* mixed with hosts: %v", err)
	}

	t.Setenv("COO_TURNSTILE_HOSTNAMES", "claim.example")

	t.Setenv("COO_SHARED", "false")
	t.Setenv("COO_TURNSTILE_SECRET", "")
	t.Setenv("COO_TURNSTILE_SITEKEY", "")

	if _, err := Load(); err != nil {
		t.Fatalf("shared off: %v", err)
	}
}

// On the dev chain Turnstile with any origin is only a warning.
func TestLoad_TurnstileAnyOriginWarnsOnDev(t *testing.T) {
	t.Setenv("COO_DATA_DIR", t.TempDir())
	t.Setenv("COO_TURNSTILE_SECRET", "s")
	t.Setenv("COO_TURNSTILE_SITEKEY", "k")

	c, err := Load()
	if err != nil || len(c.Warnings) != 1 || !strings.Contains(c.Warnings[0], "Turnstile") {
		t.Fatalf("%v %q", err, c.Warnings)
	}
}

func TestLoad_ProxiesAndBinding(t *testing.T) {
	c, err := Load()
	if err != nil || c.TrustedProxies != nil || c.ClientIPHeader != "" || c.ChallengeBindIP || c.ReadRateLimit != 300 {
		t.Fatalf("defaults: %+v %v", c, err)
	}

	if len(c.TurnstileHostnames) != 0 {
		t.Fatalf("CORS * must not pin Turnstile hostnames: %v", c.TurnstileHostnames)
	}

	t.Setenv("COO_TRUSTED_PROXIES", "173.245.48.0/20, 127.0.0.1, ::ffff:10.0.0.1, 2400:cb00::/32")
	t.Setenv("COO_CLIENT_IP_HEADER", " CF-Connecting-IP ")
	t.Setenv("COO_CHALLENGE_BIND_IP", "true")

	c, err = Load()
	if err != nil || len(c.TrustedProxies) != 4 || c.ClientIPHeader != "CF-Connecting-IP" || !c.ChallengeBindIP {
		t.Fatalf("%+v %v", c, err)
	}

	if c.TrustedProxies[1].String() != "127.0.0.1/32" || c.TrustedProxies[2].String() != "10.0.0.1/32" {
		t.Fatalf("single addresses: %v", c.TrustedProxies)
	}

	t.Setenv("COO_TRUSTED_PROXIES", "proxy.local")

	if _, err := Load(); err == nil {
		t.Fatal("host name accepted as a proxy")
	}
}

func TestLoad_ParsesBooleansStrictly(t *testing.T) {
	t.Setenv("COO_TRUST_PROXY", "1")
	t.Setenv("COO_KEEPER_ADDR", "127.0.0.1:8095")
	t.Setenv("COO_INDEXER", "FALSE")

	c, err := Load()
	if err != nil || !c.TrustProxy || c.Indexer {
		t.Fatalf("%v trustProxy=%v indexer=%v", err, c.TrustProxy, c.Indexer)
	}

	for _, k := range []string{
		"COO_TRUST_PROXY", "COO_INDEXER", "COO_SHARED", "COO_CHALLENGE_BIND_IP", "COO_SHARED_ALLOW_NO_CAPTCHA",
	} {
		t.Run(k, func(t *testing.T) {
			t.Setenv(k, "yes")

			if _, err := Load(); err == nil || !strings.Contains(err.Error(), k) {
				t.Fatalf("%s=yes: %v", k, err)
			}
		})
	}
}

// Keys an older keeper read are ignored with a notice: an old env file
// must not stop the keeper.
func TestLoad_IgnoresRemovedKeys(t *testing.T) {
	t.Setenv("COO_CLOSE_INTERVAL", "-1m")
	t.Setenv("COO_CLOSE_GRACE", "24h")
	t.Setenv("COO_GAS_WANTED_CLOSE", "0")
	// Replaced by COO_MIN_CLAIM_FEE (keepers are paid by the claim fee).
	t.Setenv("COO_MIN_CARD_LEN", "-1")

	c, err := Load()
	if err != nil || len(c.Notices) != 4 || !strings.Contains(c.Notices[0], "COO_CLOSE_INTERVAL is ignored") ||
		!strings.Contains(c.Notices[3], "COO_MIN_CARD_LEN is ignored") {
		t.Fatalf("%v %q", err, c.Notices)
	}
}

func TestLoad_RejectsOutOfRangeNumbers(t *testing.T) {
	bad := map[string]string{
		"COO_GAS_WANTED":              "0",
		"COO_GAS_WANTED_GRC20":        "-5",
		"COO_RATE_LIMIT_PER_MIN":      "-1",
		"COO_READ_RATE_LIMIT_PER_MIN": "-1",
		"COO_SHARED_PER_IP":           "-1",
		"COO_POW_BITS":                "-2",
		"COO_MIN_BALANCE":             "-1",
		"COO_INDEX_BACKFILL":          "-1",
		"COO_MAX_STREAMS":             "-1",
		"COO_MAX_STREAMS_PER_IP":      "-1",
		"COO_MIN_CLAIM_FEE":           "-1",
		"COO_INDEX_RESET_AFTER":       "-1s",
		"COO_CLAIM_TIMEOUT":           "0s",
		"COO_FAIL_PER_CAMPAIGN":       "-1",
		"COO_FAIL_WINDOW":             "0s",
		"COO_BREAKER_PAUSE":           "-1m",
		"COO_BREAKER_RATIO":           "1.5",
		"COO_IPV6_48_FACTOR":          "-1",
	}
	for k, v := range bad {
		t.Run(k, func(t *testing.T) {
			t.Setenv(k, v)

			if _, err := Load(); err == nil || !strings.Contains(err.Error(), k) {
				t.Fatalf("%s=%s: %v", k, v, err)
			}
		})
	}

	c, err := Load()
	if err != nil || c.IndexResetAfter != 5*time.Minute ||
		c.MaxStreams != 2000 || c.MaxStreamsPerIP != 4 ||
		c.FailPerCampaign != 3 || c.FailPerCreator != 5 || c.FailWindow != time.Hour || c.FailCooldown != time.Hour ||
		c.BreakerFailures != 10 || c.BreakerRatio != 0.25 || c.BreakerWindow != 10*time.Minute ||
		c.BreakerPause != 5*time.Minute || c.IPv6WideFactor != 8 {
		t.Fatalf("defaults: %+v %v", c, err)
	}

	t.Setenv("COO_RATE_LIMIT_PER_MIN", "0")

	if c, err := Load(); err != nil || c.RateLimit != 0 {
		t.Fatalf("0 disables the limit: %v", err)
	}
}

func TestLoad_RefusesSpoofableClientIPOffDev(t *testing.T) {
	t.Setenv("COO_CHAIN_ID", "test11")
	t.Setenv("COO_KEEPER_MNEMONIC", "private key words")
	t.Setenv("COO_SHARED", "false")
	t.Setenv("COO_TRUST_PROXY", "true")

	for _, addr := range []string{":8095", "0.0.0.0:8095", "10.0.0.5:8095", "keeper.internal:8095"} {
		t.Setenv("COO_KEEPER_ADDR", addr)

		if _, err := Load(); err == nil || !strings.Contains(err.Error(), "COO_TRUSTED_PROXIES") ||
			!strings.Contains(err.Error(), "127.0.0.1") {
			t.Fatalf("%s: %v", addr, err)
		}
	}

	for _, addr := range []string{"127.0.0.1:8095", "[::1]:8095", "localhost:8095"} {
		t.Setenv("COO_KEEPER_ADDR", addr)

		if _, err := Load(); err != nil {
			t.Fatalf("%s: %v", addr, err)
		}
	}

	t.Setenv("COO_KEEPER_ADDR", ":8095")
	t.Setenv("COO_TRUSTED_PROXIES", "10.0.0.0/8")

	if _, err := Load(); err != nil {
		t.Fatalf("listed proxies: %v", err)
	}

	// A client IP header without listed proxies is refused too.
	t.Setenv("COO_TRUSTED_PROXIES", "")
	t.Setenv("COO_TRUST_PROXY", "false")
	t.Setenv("COO_CLIENT_IP_HEADER", "CF-Connecting-IP")

	if _, err := Load(); err == nil {
		t.Fatal("header without proxies accepted")
	}

	// The dev chain only warns.
	t.Setenv("COO_CHAIN_ID", "dev")
	t.Setenv("COO_KEEPER_MNEMONIC", "")

	if c, err := Load(); err != nil || len(c.Warnings) != 1 {
		t.Fatalf("dev: %v %v", err, c.Warnings)
	}
}

func TestLoad_RefusesShortChallengeSecretOffDev(t *testing.T) {
	t.Setenv("COO_CHAIN_ID", "test11")
	t.Setenv("COO_KEEPER_MNEMONIC", "private key words")
	t.Setenv("COO_SHARED_ALLOW_NO_CAPTCHA", "true")
	t.Setenv("COO_CHALLENGE_SECRET", "short")

	if _, err := Load(); err == nil || !strings.Contains(err.Error(), "at least 32") {
		t.Fatalf("short secret: %v", err)
	}

	t.Setenv("COO_CHALLENGE_SECRET", strings.Repeat("s", 32))

	if _, err := Load(); err != nil {
		t.Fatalf("32 bytes: %v", err)
	}

	t.Setenv("COO_CHAIN_ID", "dev")
	t.Setenv("COO_KEEPER_MNEMONIC", "")
	t.Setenv("COO_CHALLENGE_SECRET", "short")

	if c, err := Load(); err != nil || len(c.Warnings) != 1 {
		t.Fatalf("dev: %v %v", err, c.Warnings)
	}
}

// A real key needs an explicit chain id: it never falls back to the dev
// chain's relaxed settings.
func TestLoad_MnemonicNeedsExplicitChainID(t *testing.T) {
	t.Setenv("COO_CHAIN_ID", "")
	t.Setenv("COO_KEEPER_MNEMONIC", "private key words")

	if _, err := Load(); err == nil || !strings.Contains(err.Error(), "COO_CHAIN_ID must be set") {
		t.Fatalf("mnemonic without chain id: %v", err)
	}

	t.Setenv("COO_CHAIN_ID", "dev")

	if _, err := Load(); err != nil {
		t.Fatalf("explicit dev chain: %v", err)
	}

	t.Setenv("COO_CHAIN_ID", "")
	t.Setenv("COO_KEEPER_MNEMONIC", "")

	if c, err := Load(); err != nil || c.ChainID != DevChainID || c.Mnemonic != DevKeeperMnemonic {
		t.Fatalf("no key, no chain id: %v %q", err, c.ChainID)
	}
}

// Shared campaigns keep their bot-check state in COO_DATA_DIR: off the dev
// chain a keeper without it refuses to start (the test-only escape hatch
// only gets a notice), on the dev chain it warns.
func TestLoad_SharedNeedsDataDirOffDev(t *testing.T) {
	t.Setenv("COO_CHAIN_ID", "test11")
	t.Setenv("COO_KEEPER_MNEMONIC", "private key words")
	t.Setenv("COO_KEEPER_ADDR", "127.0.0.1:8095")
	t.Setenv("COO_CORS_ORIGINS", "https://coo.example")
	t.Setenv("COO_TURNSTILE_SECRET", "s")
	t.Setenv("COO_TURNSTILE_SITEKEY", "k")
	t.Setenv("COO_DATA_DIR", "")

	if _, err := Load(); err == nil || !strings.Contains(err.Error(), "COO_DATA_DIR") {
		t.Fatalf("shared without a data dir off dev: %v", err)
	}

	t.Setenv("COO_DATA_DIR", t.TempDir())

	if c, err := Load(); err != nil || len(c.Notices) != 0 {
		t.Fatalf("with a data dir: %v %q", err, c.Notices)
	}

	t.Setenv("COO_DATA_DIR", "")
	t.Setenv("COO_SHARED", "false")

	if _, err := Load(); err != nil {
		t.Fatalf("shared off: %v", err)
	}

	t.Setenv("COO_SHARED", "")
	t.Setenv("COO_TURNSTILE_SECRET", "")
	t.Setenv("COO_TURNSTILE_SITEKEY", "")
	t.Setenv("COO_SHARED_ALLOW_NO_CAPTCHA", "true")

	c, err := Load()
	if err != nil || len(c.Notices) != 1 || !strings.Contains(c.Notices[0], "COO_DATA_DIR") {
		t.Fatalf("test-only escape hatch: %v %q", err, c.Notices)
	}

	t.Setenv("COO_SHARED_ALLOW_NO_CAPTCHA", "")
	t.Setenv("COO_CHAIN_ID", "dev")

	if c, err = Load(); err != nil || len(c.Warnings) != 1 || !strings.Contains(c.Warnings[0], "COO_DATA_DIR") {
		t.Fatalf("dev chain: %v %q", err, c.Warnings)
	}
}

// Off the dev chain, listening beyond loopback is allowed but noted.
func TestLoad_NotesPublicListenAddressOffDev(t *testing.T) {
	t.Setenv("COO_CHAIN_ID", "test11")
	t.Setenv("COO_KEEPER_MNEMONIC", "private key words")
	t.Setenv("COO_SHARED", "false")

	for addr, noted := range map[string]bool{
		":8095": true, "0.0.0.0:8095": true, "10.0.0.5:8095": true,
		"127.0.0.1:8095": false, "[::1]:8095": false, "localhost:8095": false,
	} {
		t.Setenv("COO_KEEPER_ADDR", addr)

		c, err := Load()
		if err != nil {
			t.Fatalf("%s: %v", addr, err)
		}

		got := len(c.Notices) == 1 && strings.Contains(c.Notices[0], "accepts connections from other hosts")
		if got != noted {
			t.Fatalf("%s: notices %q", addr, c.Notices)
		}
	}

	t.Setenv("COO_CHAIN_ID", "dev")
	t.Setenv("COO_KEEPER_ADDR", ":8095")

	if c, err := Load(); err != nil || len(c.Notices) != 0 {
		t.Fatalf("dev chain: %v %q", err, c.Notices)
	}
}

func TestLoad_EventRetention(t *testing.T) {
	if c, err := Load(); err != nil || c.EventRetention != 180*24*time.Hour {
		t.Fatalf("default: %v %v", c.EventRetention, err)
	}

	t.Setenv("COO_EVENT_RETENTION", "0")

	if c, err := Load(); err != nil || c.EventRetention != 0 {
		t.Fatalf("keep forever: %v %v", c.EventRetention, err)
	}

	t.Setenv("COO_EVENT_RETENTION", "-1h")

	if _, err := Load(); err == nil {
		t.Fatal("negative retention accepted")
	}
}
