// Package config loads COO_* environment variables (dev defaults).
package config

import (
	"fmt"
	"math/big"
	"net"
	"net/netip"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"
)

// DevKeeperMnemonic is the "keeper" account of config/dev-accounts.json
// (g1umae3nc8r70qgvu9s4f2p7uexezhpxqtmfsxnx). DEV ONLY: it is used when
// COO_CHAIN_ID is "dev" and COO_KEEPER_MNEMONIC is unset.
const DevKeeperMnemonic = "final frame manage dog drip reduce term leave earn scene become dream " +
	"victory husband initial mansion rent rack decide glow wish evidence fantasy neck"

// devMnemonics are the public keys of config/dev-accounts.json. Anyone can
// sign with them, so a keeper refuses them on any chain but "dev".
var devMnemonics = map[string]string{
	"platform": "source bonus chronic canvas draft south burst lottery vacant surface solve popular " +
		"case indicate oppose farm nothing bullet exhibit title speed wink action roast",
	"alice": "pipe embody defy spot fox eagle broken practice frequent offer more salt very diary " +
		"drip neck pumpkin around option acquire guard cloud six advice",
	"keeper": DevKeeperMnemonic,
	"bob": "execute airport peace they matter acid sweet attack cause sign reopen muffin innocent " +
		"jaguar hobby curious quantum jealous despair gold force repair magnet imitate",
}

// DevChainID is the local development chain: its public keys are allowed.
const DevChainID = "dev"

// DefaultRealm is the Coo realm path used when COO_REALM is unset.
const DefaultRealm = "gno.land/r/nym-pigeon999/rc2/coo"

// Config is the keeper configuration.
type Config struct {
	Addr         string
	RPCURL       string
	ChainID      string
	Realm        string
	Mnemonic     string
	GasWanted    int64
	GasWantedGRC int64
	// GasFee is "auto" (priced from the chain, see MaxGasPrice) or a fixed
	// fee per transaction in ugnot ("50000ugnot").
	GasFee string
	// MaxGasPrice caps the chain's gas price when GasFee is "auto", in
	// ugnot per 1000 gas ("2.5", "3"; default DefaultMaxGasPrice): above
	// it claims wait. nil means no cap ("0", or a fixed GasFee).
	MaxGasPrice *big.Rat
	MinClaimFee int64 // ugnot; claims of campaigns paying a lower claim fee are refused
	// AssetAllowlist lists the GRC20 tokens whose claims this keeper relays;
	// empty means every asset. Native ugnot is always relayed.
	AssetAllowlist []string
	// MaxDeposit caps the storage deposit of each Claim message
	// ("1000000ugnot"); empty names no cap, so the chain's default applies.
	MaxDeposit string
	BatchMax   int // Claim messages per transaction (group commit)
	RateLimit  int
	RateWindow time.Duration
	// ReadRateLimit bounds event reads and stream connects per client IP
	// and RateWindow (0 disables it).
	ReadRateLimit int
	TrustProxy    bool
	// TrustedProxies lists the proxies whose forwarded client address is
	// believed (COO_TRUST_PROXY); empty trusts the direct peer, whatever
	// it is.
	TrustedProxies []netip.Prefix
	// ClientIPHeader names a header a trusted proxy sets to the client
	// address (e.g. CF-Connecting-IP); empty uses X-Forwarded-For.
	ClientIPHeader string
	CORSOrigins    []string
	ClaimTimeout   time.Duration
	// ClaimEndMargin refuses the claims of a campaign whose claim period
	// ends within it, on arrival and again as they leave the queue.
	ClaimEndMargin time.Duration
	// MaxStreams and MaxStreamsPerIP bound the live event streams (SSE),
	// in total and per client.
	MaxStreams      int
	MaxStreamsPerIP int
	// IPv6WideFactor: the per-client limits (requests, streams, shared
	// claims) count an IPv6 client by its /64, and its /48 may use this
	// many times each limit (0: no /48 tier).
	IPv6WideFactor int
	LogLevel       string
	// DataDir holds the embedded store (pebble): indexed events and the
	// indexer cursor, the shared-link bot checks and the challenge
	// secret survive restarts. Empty: everything stays in memory.
	DataDir string

	// Failure budget: claims that pass simulation and still fail on chain
	// cost their full fee. A campaign (FailPerCampaign) or creator
	// (FailPerCreator) with that many on-chain failures within FailWindow
	// is not relayed for FailCooldown. BreakerFailures failures within
	// BreakerWindow, if they are BreakerRatio of the claims that reached a
	// block, pause every claim for BreakerPause. A zero count disables its
	// check.
	FailWindow      time.Duration
	FailPerCampaign int
	FailPerCreator  int
	FailCooldown    time.Duration
	BreakerWindow   time.Duration
	BreakerFailures int
	BreakerRatio    float64
	BreakerPause    time.Duration

	// Balance monitor.
	MinBalance      int64 // ugnot; claims are refused below it (0 disables)
	BalanceInterval time.Duration
	// BalanceFailAfter failed balance checks in a row make the balance
	// unreadable: off the dev chain claims are refused (balance_unknown)
	// until a check succeeds; on the dev chain the keeper only warns.
	BalanceFailAfter int
	AlertWebhookURL  string
	// RoleInterval and GasPriceInterval are how often the keeper role and
	// the chain gas price are checked: without the role, or above
	// MaxGasPrice, claims wait.
	RoleInterval     time.Duration
	GasPriceInterval time.Duration

	// Event indexer (live claim notifications).
	Indexer       bool
	IndexInterval time.Duration
	IndexBackfill int64
	// IndexSource is where events come from: IndexSourceRPC scans blocks
	// over COO_RPC_URL, IndexSourceTxIndexer queries a gnolang tx-indexer
	// (TxIndexerURL). Reads and claims always use the RPC.
	IndexSource  string
	TxIndexerURL string
	// IndexResetAfter is how long the source must stay below the indexed
	// height, with no block hash to compare, before the indexed events are
	// dropped as an old chain's.
	IndexResetAfter time.Duration
	// EventRetention drops indexed events whose block is older than this
	// (0: keep them forever).
	EventRetention time.Duration

	// Shared (one QR, many recipients) campaigns: this keeper gates them
	// when its address is the campaign gatekeeper.
	Shared           bool
	ChallengeSecret  string
	PowBits          int
	SharedPerIP      int
	SharedIPWindow   time.Duration
	TurnstileSecret  string
	TurnstileSiteKey string
	// TurnstileHostnames are the sites a Turnstile token may come from,
	// lowercase (default: the hosts of CORSOrigins). Empty means any site:
	// COO_TURNSTILE_HOSTNAMES=*, or "*" CORS origins without it. Off the dev
	// chain that is refused (checkUnsafe).
	TurnstileHostnames []string
	// ChallengeBindIP ties shared-link challenges to the client network.
	ChallengeBindIP bool
	// SharedAllowNoCaptcha lets a keeper gate shared campaigns without
	// Turnstile on a chain other than "dev".
	SharedAllowNoCaptcha bool

	// Warnings are unsafe settings tolerated on the dev chain only (they
	// stop the keeper on any other chain); the caller logs them.
	Warnings []string
	// Notices are settings worth a look that never stop the keeper (keys
	// no longer used, a costly fixed fee); the caller logs them.
	Notices []string
}

// removedKeys were read by older keepers. An old env file may still set
// them: they are ignored with a notice instead of stopping the keeper.
var removedKeys = []string{"COO_CLOSE_INTERVAL", "COO_CLOSE_GRACE", "COO_GAS_WANTED_CLOSE", "COO_MIN_CARD_LEN"}

// MinChallengeSecret is the shortest COO_CHALLENGE_SECRET accepted: a
// shorter one could be guessed offline from one issued challenge.
const MinChallengeSecret = 32

// Event sources of the indexer (COO_INDEX_SOURCE).
const (
	IndexSourceRPC       = "rpc"
	IndexSourceTxIndexer = "txindexer"
)

// Load reads the environment.
func Load() (Config, error) {
	c := Config{
		Addr:        env("COO_KEEPER_ADDR", ":8095"),
		RPCURL:      env("COO_RPC_URL", "http://127.0.0.1:26657"),
		ChainID:     env("COO_CHAIN_ID", DevChainID),
		Realm:       env("COO_REALM", DefaultRealm),
		Mnemonic:    os.Getenv("COO_KEEPER_MNEMONIC"),
		GasFee:      env("COO_GAS_FEE", GasFeeAuto),
		CORSOrigins: split(env("COO_CORS_ORIGINS", "*")),
		LogLevel:    env("COO_LOG_LEVEL", "info"),
		DataDir:     os.Getenv("COO_DATA_DIR"),
	}

	for _, k := range removedKeys {
		if _, ok := os.LookupEnv(k); ok {
			c.Notices = append(c.Notices, k+" is ignored, no longer used")
		}
	}

	steps := []func(*Config) error{loadGas, loadLimits, loadFailures, loadProxy, loadBalance, loadIndexer, loadShared}
	for _, step := range steps {
		if err := step(&c); err != nil {
			return c, err
		}
	}

	// A real key must never run on the dev chain's relaxed settings because
	// COO_CHAIN_ID was forgotten.
	if c.Mnemonic != "" && strings.TrimSpace(os.Getenv("COO_CHAIN_ID")) == "" {
		return c, fmt.Errorf("COO_CHAIN_ID must be set when COO_KEEPER_MNEMONIC is (%q is assumed only without a key)",
			DevChainID)
	}

	if c.Mnemonic == "" {
		if c.ChainID != DevChainID {
			return c, fmt.Errorf("COO_KEEPER_MNEMONIC is required on chain %q", c.ChainID)
		}

		c.Mnemonic = DevKeeperMnemonic
	} else if name := devAccount(c.Mnemonic); c.ChainID != DevChainID && name != "" {
		// Its key is public (config/dev-accounts.json): anyone could drain it.
		return c, fmt.Errorf(
			"COO_KEEPER_MNEMONIC is the public dev %s key; use a private key on chain %q", name, c.ChainID)
	}

	// The proof of work alone does not stop a bot farm on a public chain.
	if c.Shared && c.ChainID != DevChainID && c.TurnstileSecret == "" && !c.SharedAllowNoCaptcha {
		return c, fmt.Errorf("shared QR campaigns need Cloudflare Turnstile on chain %q: set "+
			"COO_TURNSTILE_SECRET and COO_TURNSTILE_SITEKEY, or COO_SHARED=false, or accept the risk "+
			"with COO_SHARED_ALLOW_NO_CAPTCHA=true", c.ChainID)
	}

	err := c.checkUnsafe()

	return c, err
}

// loadGas reads the gas limits, fees and claim cost bounds.
func loadGas(c *Config) error {
	var err error
	// Caps per claim, not what a claim costs: a tx asks for the simulated
	// usage + 20% + 500k (GasWithMargin), and the chain charges the whole
	// fee of what it asks for, used or not. A ugnot claim of a single-use
	// link uses ~27M on gnodev; shared and sealed claims use a few M more,
	// and a GRC20 gift more again (the transfer goes through grc20reg).
	if c.GasWanted, err = posIntEnv("COO_GAS_WANTED", 40_000_000); err != nil {
		return err
	}

	if c.GasWantedGRC, err = posIntEnv("COO_GAS_WANTED_GRC20", 50_000_000); err != nil {
		return err
	}
	// Keepers are paid by the campaign's claim fee: the realm pays it to a
	// submitter holding the keeper role (realm default 50000 ugnot, 0.05
	// GNOT). A claim of a single-use link also deletes its message card, and
	// the VM refunds that storage to the signer (~100 ugnot per card char:
	// ~37,500 ugnot for a 400-char card). Against that, the keeper pays
	// gasWanted × gas price × 1.2 with COO_GAS_FEE=auto: ~40,000 ugnot for
	// a ~27M ugnot claim at 1ugnot/1000gas. A shared claim earns no card
	// refund and pays the claimant entry's deposit, so it nets close to
	// nothing at the default fee. Campaigns paying less than
	// COO_MIN_CLAIM_FEE are refused (0: any).
	if c.MinClaimFee, err = nonNegIntEnv("COO_MIN_CLAIM_FEE", 0); err != nil {
		return err
	}
	// A GRC20 gift to an address new to the token locks a ~2KB balance
	// entry (~0.2 GNOT) paid by the keeper; the recipient gets it back by
	// emptying the balance (see COO_ASSET_ALLOWLIST). A shared claim adds
	// the recipient to the campaign's claimants (~4,000 ugnot). Unset, a
	// Claim message names no cap and the chain's default applies.
	if c.MaxDeposit, err = depositEnv("COO_MAX_DEPOSIT"); err != nil {
		return err
	}
	// Tokens to relay; any other token's recipients claim with their own
	// wallet. Unset: every asset.
	c.AssetAllowlist = split(os.Getenv("COO_ASSET_ALLOWLIST"))

	// Above this chain gas price (ugnot per 1000 gas) claims wait; "0" sends
	// at any price.
	if c.MaxGasPrice, err = ratEnv("COO_MAX_GAS_PRICE", DefaultMaxGasPrice); err != nil {
		return err
	}

	if feeErr := checkGasFee(c); feeErr != nil {
		return feeErr
	}

	// Claim messages per transaction. A failed transaction of several
	// claims falls back to one per claim, so small batches keep what one
	// failure costs low while still sharing the per-transaction overhead.
	batch, err := intEnv("COO_BATCH_MAX", 2)
	if err != nil {
		return err
	}

	if batch < 1 || batch > 50 {
		return fmt.Errorf("COO_BATCH_MAX must be 1..50")
	}

	c.BatchMax = int(batch)

	return nil
}

// GasFeeAuto prices each transaction from the chain's gas price.
const GasFeeAuto = "auto"

// checkGasFee requires COO_GAS_FEE to be "auto" or an amount of ugnot, and
// notes a fixed fee that loses money on every lone claim.
func checkGasFee(c *Config) error {
	if c.GasFee == GasFeeAuto {
		return nil
	}

	digits, ok := strings.CutSuffix(c.GasFee, "ugnot")

	fee, err := strconv.ParseInt(digits, 10, 64)
	if !ok || err != nil || fee <= 0 || digits[0] == '+' {
		return fmt.Errorf("COO_GAS_FEE: %q is neither %q nor an amount of ugnot (e.g. 50000ugnot)", c.GasFee, GasFeeAuto)
	}

	// A fixed fee is paid per transaction, whatever its gas: a claim sent
	// alone is repaid only by its campaign's claim fee.
	if c.MinClaimFee > 0 && fee > c.MinClaimFee {
		c.Notices = append(c.Notices, fmt.Sprintf("COO_GAS_FEE=%s is above COO_MIN_CLAIM_FEE=%d: a claim sent alone "+
			"for a campaign paying that claim fee loses money; prefer COO_GAS_FEE=auto", c.GasFee, c.MinClaimFee))
	}

	if env("COO_MAX_GAS_PRICE", "") != "" {
		c.Notices = append(c.Notices, "COO_MAX_GAS_PRICE only applies to COO_GAS_FEE=auto; it is ignored with a fixed fee")
	}

	c.MaxGasPrice = nil

	return nil
}

// loadLimits reads the per-client request limits and timeouts.
func loadLimits(c *Config) error {
	var err error

	ints := []struct {
		dst *int
		key string
		def int64
	}{
		{&c.RateLimit, "COO_RATE_LIMIT_PER_MIN", 30},
		{&c.ReadRateLimit, "COO_READ_RATE_LIMIT_PER_MIN", 300},
		{&c.MaxStreams, "COO_MAX_STREAMS", 2000},
		{&c.MaxStreamsPerIP, "COO_MAX_STREAMS_PER_IP", 4},
		{&c.IPv6WideFactor, "COO_IPV6_48_FACTOR", 8},
	}
	for _, f := range ints {
		n, intErr := nonNegIntEnv(f.key, f.def)
		if intErr != nil {
			return intErr
		}

		*f.dst = int(n)
	}

	c.RateWindow = time.Minute

	if c.ClaimTimeout, err = durEnv("COO_CLAIM_TIMEOUT", "90s"); err != nil {
		return err
	}

	if c.ClaimTimeout <= 0 {
		return fmt.Errorf("COO_CLAIM_TIMEOUT must be positive")
	}

	// A claim sent just before its campaign's claim end passes simulation
	// and can still reach a block after it, paying its fee for nothing.
	c.ClaimEndMargin, err = durEnv("COO_CLAIM_END_MARGIN", "30s")

	return err
}

// loadFailures reads the failure budget of claims that fail on chain.
func loadFailures(c *Config) error {
	counts := []struct {
		dst *int
		key string
		def int64
	}{
		{&c.FailPerCampaign, "COO_FAIL_PER_CAMPAIGN", 3},
		{&c.FailPerCreator, "COO_FAIL_PER_CREATOR", 5},
		{&c.BreakerFailures, "COO_BREAKER_FAILURES", 10},
	}
	for _, f := range counts {
		n, err := nonNegIntEnv(f.key, f.def)
		if err != nil {
			return err
		}

		*f.dst = int(n)
	}

	durs := []struct {
		dst *time.Duration
		key string
		def string
	}{
		{&c.FailWindow, "COO_FAIL_WINDOW", "1h"},
		{&c.FailCooldown, "COO_FAIL_COOLDOWN", "1h"},
		{&c.BreakerWindow, "COO_BREAKER_WINDOW", "10m"},
		{&c.BreakerPause, "COO_BREAKER_PAUSE", "5m"},
	}
	for _, f := range durs {
		d, err := durEnv(f.key, f.def)
		if err != nil {
			return err
		}

		if d == 0 {
			return fmt.Errorf("%s must be > 0 (set the matching count to 0 to turn the check off)", f.key)
		}

		*f.dst = d
	}

	v := env("COO_BREAKER_RATIO", "0.25")

	r, err := strconv.ParseFloat(v, 64)
	if err != nil || !(r > 0 && r <= 1) {
		return fmt.Errorf("COO_BREAKER_RATIO: %q is not a number in (0, 1]", v)
	}

	c.BreakerRatio = r

	return nil
}

// loadProxy reads how the client address is found behind proxies.
func loadProxy(c *Config) error {
	var err error
	if c.TrustProxy, err = boolEnv("COO_TRUST_PROXY", false); err != nil {
		return err
	}

	if c.TrustedProxies, err = prefixesEnv("COO_TRUSTED_PROXIES"); err != nil {
		return err
	}

	c.ClientIPHeader = strings.TrimSpace(os.Getenv("COO_CLIENT_IP_HEADER"))

	return nil
}

// loadBalance reads the balance, keeper role and gas price monitor
// settings.
func loadBalance(c *Config) error {
	var err error
	if c.MinBalance, err = nonNegIntEnv("COO_MIN_BALANCE", 1_000_000); err != nil {
		return err
	}

	if c.BalanceInterval, err = durEnv("COO_BALANCE_INTERVAL", "30s"); err != nil {
		return err
	}

	failAfter, err := posIntEnv("COO_BALANCE_FAILURES", 3)
	if err != nil {
		return err
	}

	if failAfter > 100 {
		return fmt.Errorf("COO_BALANCE_FAILURES must be 1..100")
	}

	c.BalanceFailAfter = int(failAfter)

	intervals := []struct {
		dst *time.Duration
		key string
		def string
	}{
		{&c.RoleInterval, "COO_ROLE_INTERVAL", "60s"},
		{&c.GasPriceInterval, "COO_GAS_PRICE_INTERVAL", "10s"},
	}
	for _, f := range intervals {
		d, durErr := durEnv(f.key, f.def)
		if durErr != nil {
			return durErr
		}

		if d == 0 {
			return fmt.Errorf("%s must be > 0", f.key)
		}

		*f.dst = d
	}

	c.AlertWebhookURL = os.Getenv("COO_ALERT_WEBHOOK_URL")

	return nil
}

// loadIndexer reads the event indexer settings.
func loadIndexer(c *Config) error {
	var err error
	if c.Indexer, err = boolEnv("COO_INDEXER", true); err != nil {
		return err
	}

	if c.IndexInterval, err = durEnv("COO_INDEX_INTERVAL", "2s"); err != nil {
		return err
	}

	if c.IndexBackfill, err = nonNegIntEnv("COO_INDEX_BACKFILL", 2000); err != nil {
		return err
	}

	if c.IndexResetAfter, err = durEnv("COO_INDEX_RESET_AFTER", "5m"); err != nil {
		return err
	}

	// 180 days of claim history for the dashboard chart and notifications.
	if c.EventRetention, err = durEnv("COO_EVENT_RETENTION", "4320h"); err != nil {
		return err
	}

	c.IndexSource = strings.ToLower(env("COO_INDEX_SOURCE", IndexSourceRPC))

	c.TxIndexerURL = os.Getenv("COO_TX_INDEXER_URL")
	switch c.IndexSource {
	case IndexSourceRPC:
	case IndexSourceTxIndexer:
		if c.Indexer && c.TxIndexerURL == "" {
			return fmt.Errorf("COO_INDEX_SOURCE=txindexer needs COO_TX_INDEXER_URL")
		}
	default:
		return fmt.Errorf("COO_INDEX_SOURCE must be %q or %q", IndexSourceRPC, IndexSourceTxIndexer)
	}

	return nil
}

// loadShared reads the shared-campaign gatekeeper settings.
func loadShared(c *Config) error {
	var err error
	if c.Shared, err = boolEnv("COO_SHARED", true); err != nil {
		return err
	}

	c.ChallengeSecret = os.Getenv("COO_CHALLENGE_SECRET")

	bits, err := nonNegIntEnv("COO_POW_BITS", 18)
	if err != nil {
		return err
	}

	perIP, err := nonNegIntEnv("COO_SHARED_PER_IP", 3)
	if err != nil {
		return err
	}

	c.PowBits, c.SharedPerIP = int(bits), int(perIP)
	if c.SharedIPWindow, err = durEnv("COO_SHARED_IP_WINDOW", "24h"); err != nil {
		return err
	}

	c.TurnstileSecret = os.Getenv("COO_TURNSTILE_SECRET")

	c.TurnstileSiteKey = os.Getenv("COO_TURNSTILE_SITEKEY")
	if (c.TurnstileSecret == "") != (c.TurnstileSiteKey == "") {
		return fmt.Errorf("set both COO_TURNSTILE_SECRET and COO_TURNSTILE_SITEKEY, or neither")
	}

	if c.TurnstileHostnames, err = turnstileHosts(os.Getenv("COO_TURNSTILE_HOSTNAMES"), c.CORSOrigins); err != nil {
		return err
	}

	if c.ChallengeBindIP, err = boolEnv("COO_CHALLENGE_BIND_IP", false); err != nil {
		return err
	}

	c.SharedAllowNoCaptcha, err = boolEnv("COO_SHARED_ALLOW_NO_CAPTCHA", false)

	return err
}

// checkUnsafe refuses settings that let anyone fake their client address,
// forge challenges or pass Turnstile from any site. On the dev chain they
// only become Warnings.
func (c *Config) checkUnsafe() error {
	var problems []string

	if (c.TrustProxy || c.ClientIPHeader != "") && len(c.TrustedProxies) == 0 && !loopback(c.Addr) {
		problems = append(problems, fmt.Sprintf("COO_TRUST_PROXY=true or COO_CLIENT_IP_HEADER believes the client "+
			"address sent by any peer, and COO_KEEPER_ADDR=%q accepts connections from other hosts, so anyone "+
			"could fake their IP: bind the keeper to the proxy's host (COO_KEEPER_ADDR=127.0.0.1:8095) or "+
			"list the proxies in COO_TRUSTED_PROXIES", c.Addr))
	}

	// Turnstile checks the site a token was solved on only against known
	// hosts: with "*" origins and no COO_TURNSTILE_HOSTNAMES, a token solved
	// on any site that embeds the site key would pass.
	if c.Shared && c.TurnstileSecret != "" && len(c.TurnstileHostnames) == 0 {
		problems = append(problems, "Turnstile is on but no web app host is known (COO_TURNSTILE_HOSTNAMES=*, "+
			"or COO_CORS_ORIGINS=* with COO_TURNSTILE_HOSTNAMES unset), so tokens solved on any site would "+
			"pass: list the web app's origins in COO_CORS_ORIGINS or its hosts in COO_TURNSTILE_HOSTNAMES")
	}

	if n := len(c.ChallengeSecret); n > 0 && n < MinChallengeSecret {
		problems = append(problems, fmt.Sprintf("COO_CHALLENGE_SECRET has %d bytes: use at least %d "+
			"(e.g. openssl rand -hex 32), or unset it to use a random one", n, MinChallengeSecret))
	}

	// Used challenges and per-IP claim counts live in the store: without
	// one, a restart lets every recent challenge be replayed and resets the
	// per-IP limits. The test-only COO_SHARED_ALLOW_NO_CAPTCHA, which
	// already accepts weaker bot checks, only gets a notice.
	if c.Shared && c.DataDir == "" {
		msg := "shared QR campaigns are on without COO_DATA_DIR, so a restart forgets the used challenges " +
			"(replayable until they expire) and the per-IP claim counts: set COO_DATA_DIR, or COO_SHARED=false"
		if c.SharedAllowNoCaptcha {
			c.Notices = append(c.Notices, msg)
		} else {
			problems = append(problems, msg)
		}
	}

	if c.ChainID != DevChainID && !loopback(c.Addr) {
		c.Notices = append(c.Notices, fmt.Sprintf("COO_KEEPER_ADDR=%q accepts connections from other hosts on "+
			"chain %q: bind 127.0.0.1 behind a proxy (COO_KEEPER_ADDR=127.0.0.1:8095) unless this is meant",
			c.Addr, c.ChainID))
	}

	if len(problems) == 0 {
		return nil
	}

	if c.ChainID == DevChainID {
		c.Warnings = append(c.Warnings, problems...)

		return nil
	}

	return fmt.Errorf("unsafe on chain %q: %s", c.ChainID, strings.Join(problems, "; "))
}

// loopback reports whether addr (host:port) only accepts local
// connections. An empty host listens on every interface.
func loopback(addr string) bool {
	host, _, err := net.SplitHostPort(addr)
	if err != nil {
		host = addr
	}

	if strings.EqualFold(host, "localhost") {
		return true
	}

	a, err := netip.ParseAddr(strings.Trim(host, "[]"))

	return err == nil && a.Unmap().IsLoopback()
}

// devAccount names the dev account whose mnemonic m is ("" for none),
// ignoring whitespace differences.
func devAccount(m string) string {
	m = strings.Join(strings.Fields(m), " ")
	for name, dev := range devMnemonics {
		if m == dev {
			return name
		}
	}

	return ""
}

// depositEnv reads an optional storage deposit cap: a positive amount of
// ugnot ("1000000ugnot"), returned normalized; "" when unset.
func depositEnv(k string) (string, error) {
	v := strings.TrimSpace(os.Getenv(k))
	if v == "" {
		return "", nil
	}

	digits, ok := strings.CutSuffix(v, "ugnot")

	n, err := strconv.ParseInt(digits, 10, 64)
	if !ok || err != nil || n <= 0 || digits[0] == '+' {
		return "", fmt.Errorf("%s: %q is not a positive amount of ugnot (e.g. 1000000ugnot); "+
			"leave it unset to use the chain's default", k, v)
	}

	return strconv.FormatInt(n, 10) + "ugnot", nil
}

// DefaultMaxGasPrice is COO_MAX_GAS_PRICE when unset (ugnot per 1000 gas).
const DefaultMaxGasPrice = "5"

// ratEnv parses a non-negative decimal or fraction ("2.5", "1/3"); unset or
// empty means def, zero means nil.
func ratEnv(k, def string) (*big.Rat, error) {
	v := env(k, def)
	if v == "" {
		return nil, nil //nolint:nilnil // nil: no cap
	}

	r, ok := new(big.Rat).SetString(v)
	if !ok || r.Sign() < 0 {
		return nil, fmt.Errorf("%s: %q is not a non-negative number", k, v)
	}

	if r.Sign() == 0 {
		return nil, nil //nolint:nilnil // 0: no cap
	}

	return r, nil
}

// prefixesEnv parses comma-separated IPs or CIDRs ("10.0.0.0/8,::1").
func prefixesEnv(k string) ([]netip.Prefix, error) {
	var out []netip.Prefix

	for _, v := range split(os.Getenv(k)) {
		if p, err := netip.ParsePrefix(v); err == nil {
			out = append(out, p.Masked())

			continue
		}

		a, err := netip.ParseAddr(v)
		if err != nil {
			return nil, fmt.Errorf("%s: %q is not an IP or CIDR", k, v)
		}

		a = a.Unmap()
		out = append(out, netip.PrefixFrom(a, a.BitLen()))
	}

	return out, nil
}

// turnstileHosts reads COO_TURNSTILE_HOSTNAMES (v): the listed hosts,
// lowercase; none (any site) for "*"; the hosts of the CORS origins when
// unset.
func turnstileHosts(v string, origins []string) ([]string, error) {
	hosts := split(v)
	if len(hosts) == 0 {
		hosts = originHosts(origins)
	}

	for i, h := range hosts {
		if h == "*" {
			if len(hosts) > 1 {
				return nil, fmt.Errorf("COO_TURNSTILE_HOSTNAMES: \"*\" (any site) cannot be combined with host names")
			}

			return nil, nil
		}

		hosts[i] = strings.ToLower(h)
	}

	return hosts, nil
}

// originHosts are the host names of the allowed CORS origins; none when
// any origin is allowed.
func originHosts(origins []string) []string {
	var hosts []string

	for _, o := range origins {
		if o == "*" {
			return nil
		}

		if u, err := url.Parse(o); err == nil && u.Hostname() != "" {
			hosts = append(hosts, u.Hostname())
		}
	}

	return hosts
}

func env(k, def string) string {
	if v, ok := os.LookupEnv(k); ok && v != "" {
		return v
	}

	return def
}

// boolEnv parses a boolean (strconv.ParseBool: true, false, 1, 0, ...);
// unset or empty means def.
func boolEnv(k string, def bool) (bool, error) {
	v := env(k, "")
	if v == "" {
		return def, nil
	}

	b, err := strconv.ParseBool(v)
	if err != nil {
		return false, fmt.Errorf("%s: %q is not true or false", k, v)
	}

	return b, nil
}

func intEnv(k string, def int64) (int64, error) {
	v := env(k, "")
	if v == "" {
		return def, nil
	}

	n, err := strconv.ParseInt(v, 10, 64)
	if err != nil {
		return 0, fmt.Errorf("%s: %w", k, err)
	}

	return n, nil
}

// nonNegIntEnv is intEnv refusing negative values.
func nonNegIntEnv(k string, def int64) (int64, error) {
	n, err := intEnv(k, def)
	if err == nil && n < 0 {
		return 0, fmt.Errorf("%s must be >= 0", k)
	}

	return n, err
}

// posIntEnv is intEnv refusing zero and negative values.
func posIntEnv(k string, def int64) (int64, error) {
	n, err := intEnv(k, def)
	if err == nil && n <= 0 {
		return 0, fmt.Errorf("%s must be > 0", k)
	}

	return n, err
}

// durEnv parses a non-negative duration.
func durEnv(k, def string) (time.Duration, error) {
	d, err := time.ParseDuration(env(k, def))
	if err != nil {
		return 0, fmt.Errorf("%s: %w", k, err)
	}

	if d < 0 {
		return 0, fmt.Errorf("%s must not be negative", k)
	}

	return d, nil
}

func split(s string) []string {
	var out []string

	for _, p := range strings.Split(s, ",") {
		if p = strings.TrimSpace(p); p != "" {
			out = append(out, p)
		}
	}

	return out
}
