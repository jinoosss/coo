# Production deployment

**English** | [한국어](deploy.ko.md)

This guide deploys Coo to a public gno.land network under a namespace of your choice, registers the keeper, and runs the keeper and the web app for real users. Every example here is meant to be safe to copy.

Trying Coo on a local gnodev, on the shared dev.gnoswap network or in web previews? Use the [test deployment guide](deploy-test.md): it keeps the relaxed settings (open CORS, no captcha, LAN-wide keeper) that must never reach production.

## What gets deployed

Eight packages, in this order. Every path is rewritten from the repository's `jinoosss` to your namespace `<ns>` (imports and `gnomod.toml`; the realms read their own path at init):

| Package                         | Role                                                                                       |
| ------------------------------- | ------------------------------------------------------------------------------------------ |
| `gno.land/p/<ns>/access/v0`     | Access manager: admin, roles.                                                              |
| `gno.land/p/<ns>/coo/fault/v0`  | Error codes (`coo: <code>: <detail>`).                                                     |
| `gno.land/p/<ns>/coo/linkkey/v0`| Link keys: claim message and signature check, sealed-amount commitment.                    |
| `gno.land/p/<ns>/coo/campaign/v0`| Domain model: campaigns, links, rules, fees, AddLinks entries.                            |
| `gno.land/p/<ns>/coo/v0`        | Packed storage of campaigns, links, message cards, claimants and reserves.                 |
| `gno.land/r/<ns>/coo/access`    | Permissions of the two realms below: admin; `keeper` (1), `treasury_manager` (2) and `governance` (3) roles. |
| `gno.land/r/<ns>/coo/treasury`  | Treasury: receives the service fees; the `treasury_manager` role withdraws.                |
| `gno.land/r/<ns>/coo`           | The Coo realm. Its fee collector is `gno.land/r/<ns>/coo/treasury` by default.             |

`<ns>` defaults to `jinoosss` and may contain sub-paths, e.g. `jinoosss/rc2` gives `gno.land/r/jinoosss/rc2/coo`. Each path can be used only once per chain, so use a new namespace (or sub-path) for every release you deploy.

Permissions after deployment, all held by the access realm:

- **Admin**: the deploy key, held in `gno.land/p/nt/ownable/v0`. The root of trust. Moves its seat in two steps (`ProposeAdmin(addr)`, then `AcceptAdmin()` signed by `addr`), grants or revokes every role and creates new ones. In the Coo realm it alone sets the fee collector and sweeps surplus funds.
- **`governance` role (3)**: optional operators the admin appoints (`GrantRole(3, addr)`; accounts or a governance realm). Empty at first. In the Coo realm they share the creator allowlist, service fees, claim fee, card size, shared QR hourly limit, halt and keeper URL listing; in the access realm they grant and revoke the keeper role. They cannot move the admin seat, add governance members, grant the treasury manager role or move funds. Neither admin nor governance touches campaign funds.
- **`keeper` role (1)**: claim relayers; only a member can gatekeep shared QR campaigns, and the realm pays claim fees only to members. Empty at first (`scripts/register-keeper.sh` grants it, signed by the admin or a governance member). The role grants no power over campaigns: only a campaign's creator may `Close` and `Purge` it (and receives the storage refund).
- **`treasury_manager` role (2)**: withdraws from the treasury. Empty at first: grant it to a key other than the admin's, so a leaked manager key can withdraw but cannot grant roles or take the admin seat. Only the admin grants it. It does not protect against a leaked admin key, which can grant itself the role and withdraw: keep the admin on a multisig or a governance realm.

## Requirements

- `gnokey` (and `gno` for tests) in `PATH` or `~/go/bin`; `curl`.
- A gnokey key (`--key`) funded with about **29 GNOT**: ≈20.9 GNOT storage deposit for the eight packages plus a 1 GNOT gas fee each, and 1 GNOT more per initial setting (measured on gnodev at 100 ugnot/byte; the dry run prices the first packages on your chain). `deploy.sh` stops before signing anything if the balance is below its estimate (`--no-balance-check` skips that on chains with cheaper storage).
- On chains that enforce namespaces (`r/sys/names`, e.g. the official testnets), the first path element of `<ns>` must be registered to the key's address. That element is a registered name and may contain hyphens (e.g. `nym-pigeon999/rc0`, a name registered in `gno.land/r/sys/namereg/v0`). On a chain without that check, whoever publishes a path first owns it; `deploy.sh` checks afterwards that `access.Admin()` is your key.
- **Never** use the keys in `config/dev-accounts.json` on a public network; their mnemonics are public. `deploy.sh` and `register-keeper.sh` refuse them (as signer, `KEEPER` or `CREATORS`) on any chain but the local `dev`.

## 1. Configure

All settings live in config files, so the commands need no arguments:

```bash
cp config/deploy.local.env.example config/deploy.local.env
```

```bash
# config/deploy.local.env (gitignored: *.local.* is ignored)
NAMESPACE=jinoosss/rc2
CHAIN_ID=test11
RPC_URL=https://rpc.test11.testnets.gno.land
DEPLOY_KEY=mykey
# optional initial settings
CREATORS=g1alice…,g1bob…     # allowlist (used when OPEN_CREATION=false)
OPEN_CREATION=false          # only admin, governance and CREATORS (empty: leave as is)
CAMPAIGN_FEE=1000000         # service fees (ugnot, to the treasury)
LINK_FEE=10000
CARD_LEN=400                 # message card size (realm default 400)
# for register-keeper.sh
KEEPER=g1keeper…
KEEPER_URL=https://keeper.example
```

- Every key and its default is documented in `config/deploy.env` (committed, no secrets). The scripts load it first, then `config/deploy.local.env`.
- One file per network: `config/deploy.test11.local.env`, used with `--config config/deploy.test11.local.env` (or `DEPLOY_CONFIG=…`).
- Precedence: flags > shell environment > `--config` / `deploy.local.env` > `deploy.env`. Each flag has a key: `[namespace]`/`NAMESPACE`, `--chain-id`/`CHAIN_ID`, `--remote`/`RPC_URL`, `--key`/`DEPLOY_KEY`, `--home`/`GNOKEY_HOME`, `--password-stdin`/`PASSWORD_STDIN=1`, `--gas-fee`/`GAS_FEE`, `--max-deposit`/`MAX_DEPOSIT`, `--creators`/`CREATORS`, `--closed-creation`/`OPEN_CREATION=false`, `--fees C,L`/`CAMPAIGN_FEE`,`LINK_FEE`, `--card-len`/`CARD_LEN`, `--keeper`/`KEEPER`, `--url`/`KEEPER_URL`.
- Unknown keys in a config file are an error (typos do not pass silently).
- `CLAIM_FEE` (`--claim-fee`) and `SHARED_CLAIMS_PER_HOUR` (`--shared-per-hour`) set the claim fee and the shared QR hourly limit; empty keeps the realm defaults (50,000 ugnot = 0.05 GNOT per claim, 300 shared claims per hour). The admin or governance can change them later with `SetClaimFee` and `SetSharedClaimsPerHour` (see "Later administration").
- Values are assigned, never run: a value is a bare word, `"double quoted"` (may contain spaces) or `'single quoted'` (taken literally), optionally followed by `# comment`. `$HOME`, `${HOME}` and a leading `~` expand; any other `$`, a backtick, `;`, `|`, `&`, `<`, `>`, `(` or `)` is refused.
- `RPC_URL=https://host` gets `:443` appended for gnokey. Before anything else, the scripts read the RPC's `/status` and stop unless it serves `CHAIN_ID`.
- `CREATORS` must be lowercase `g1…` addresses, comma-separated; a malformed one stops the script before anything is signed. `--fees` takes both values, `C,L` (e.g. `--fees 1000000,10000`).
- The key password is asked once, after the plan and the chain id confirmation, and checked offline before anything is sent (three tries). Every later transaction reuses it, so the run needs no more input. Without a terminal (CI, pipes), pass it on stdin with `--password-stdin` / `PASSWORD_STDIN=1`.

## 2. Deploy

Always simulate first:

```bash
scripts/deploy.sh --dry-run
```

The dry run type-checks and prices the packages that import nothing of this deployment; the others import them, so their simulation is skipped until those exist on chain (the script says so).

Before the plan is printed, both the dry run and the deploy check, without signing anything:

- the RPC serves `CHAIN_ID`;
- the packages the deployment imports from elsewhere (`gno.land/p/nt/bptree/v0`, `gno.land/p/nt/ownable/v0`, `gno.land/r/nt/grc20reg/v0`) are on the chain;
- none of the eight target paths is taken (each can be published once per chain);
- the signer's balance covers the estimate (a warning in a dry run, an error otherwise);
- the signer and `CREATORS` are not public dev keys.

Then deploy (you confirm by typing the chain id; `--yes` skips it):

```bash
scripts/deploy.sh
```

After the eight packages, the script applies the initial settings in a safe order: `SetOpenCreation(false)` first when `OPEN_CREATION=false`, then `AddCreator` for each of `CREATORS`, `SetFees`, `SetCardLength`. It then checks that `access.Admin()` is the signing key and that `ConfigJSON()` reports the configured settings, and exits non-zero otherwise.

If a step fails, the script prints what was already published and applied, and what to do:

- During the packages: the published paths are taken; fix the cause and deploy under a new namespace (e.g. `jinoosss/rc2`).
- During the settings: the realm is deployed; fix the cause and re-apply the settings with `--configure-only`. If creation was meant to be closed and is still open, the script says so.

`--configure-only` deploys nothing. It compares the configured settings with the realm under the namespace and applies only what differs (closing creation first, opening it last), signed by the access admin or governance, then checks the result. Use it to finish a failed deploy or to change settings later from the config file. Empty settings are left as they are (`OPEN_CREATION=true` reopens creation); `CREATORS` are only ever added (remove one with `RemoveCreator`).

```bash
scripts/deploy.sh --configure-only --dry-run
scripts/deploy.sh --configure-only
```

Check:

```bash
gnokey query vm/qeval --data 'gno.land/r/jinoosss/rc2/coo.ConfigJSON()' -remote rpc.test11.testnets.gno.land:443
gnokey query vm/qeval --data 'gno.land/r/jinoosss/rc2/coo/access.Admin()' -remote rpc.test11.testnets.gno.land:443
```

`feeCollector` in `ConfigJSON()` must equal `treasury.Address()`, and `access.Admin()` must be your key.

To withdraw service fees later, grant the treasury manager role to a separate key:

```bash
gnokey maketx call -pkgpath gno.land/r/jinoosss/rc2/coo/access -func GrantRole -args 2 -args g1manager… …
```

## 3. Register the keeper

The keeper (claim relayer) is a separate account that submits claims for recipients and pays their gas; the realm pays it each campaign's claim fee for every claim it submits, as long as its account holds the keeper role (see "Keeper economics" below). Create a fresh key for it (`gnokey generate`, then `gnokey add <name> -recover`) and fund it with a few GNOT.

Register it with the admin key. The script grants the `keeper` role in the access realm (`GrantRole(1, addr)`), then lists its URL in the Coo realm (`RegisterKeeper(addr, url)`). Only a keeper can gatekeep shared QR campaigns or receive claim fees, and `IsKeeper(addr)` / `KeeperURL(addr)` tell clients whether an account is a keeper and where its API is:

```bash
scripts/register-keeper.sh --dry-run   # KEEPER and KEEPER_URL from the config
scripts/register-keeper.sh
```

Re-run with another `KEEPER_URL` (or `--url`) to update the listed endpoint. `--unregister` revokes the role and removes the listing; use it at once if the keeper key leaks.

The script reads the result back and exits non-zero unless it holds: after a registration `HasRole` is true and `KeeperURL` is the given URL; after `--unregister` `HasRole` is false and nothing is listed. A query that fails (unreachable RPC, wrong namespace) is an error, never read as "no role", so a non-zero exit after `--unregister` means the keeper may still be active.

## 4. Run the keeper

The keeper is one Go binary (`keeper/cmd/coo-keeper`) configured only through `COO_*` environment variables. Run one instance per chain as a service under its own unprivileged user, bound to a loopback port behind a reverse proxy or tunnel that serves HTTPS (see "Ingress"); the host opens no other port for it. The examples use systemd and the instance name `<name>` (any short name for the chain, e.g. `test11`); any supervisor that sets the environment and restarts the process works the same way.

Build it for the host and install it:

```bash
cd keeper && CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -o coo-keeper ./cmd/coo-keeper   # or GOARCH=arm64
sudo install -m 0755 coo-keeper /usr/local/bin/coo-keeper
sudo useradd --system --no-create-home --shell /usr/sbin/nologin coo
```

Keep the settings in two files, so the public part can be reviewed and versioned while the secrets stay on the host:

| File | Holds | Owner and mode |
| ---- | ----- | -------------- |
| `/etc/coo-keeper/<name>.env` | public settings | `root:root`, `0644` |
| `/etc/coo-keeper/<name>.secrets.env` | secrets | `root:coo`, `0640` (or `root:root`, `0600`: systemd reads environment files as root before it starts the keeper as `coo`) |

Never put secrets on a command line: they end up in the shell history and in `ps`.

### Public settings

```bash
# /etc/coo-keeper/test11.env
COO_CHAIN_ID=test11
COO_RPC_URL=https://rpc.test11.testnets.gno.land
# the deployed path; the web's VITE_REALM must be the same
COO_REALM=gno.land/r/jinoosss/rc2/coo

# placement: loopback only, behind a proxy on the same host
COO_KEEPER_ADDR=127.0.0.1:8095
COO_TRUST_PROXY=true
COO_TRUSTED_PROXIES=127.0.0.1/32,::1/128
COO_CORS_ORIGINS=https://<web domain>
COO_DATA_DIR=/var/lib/coo-keeper/test11

# shared QR campaigns need Turnstile (the secret key is in the secrets file)
COO_TURNSTILE_SITEKEY=0x4AAAAAAA…
# tokens this keeper sponsors (ugnot always); never a faucet or cheap-supply token
COO_ASSET_ALLOWLIST=gno.land/r/your-namespace/your-token.SYMBOL
COO_MIN_BALANCE=1000000
COO_LOG_LEVEL=info
```

systemd reads this file, so write plain `KEY=VALUE` lines: no quotes, no spaces, no `export`, no comment after a value (systemd keeps it as part of the value) and no `$` (systemd does not expand it). Comments go on their own lines.

Keep secrets out of it: no mnemonic, Turnstile secret, challenge secret or webhook URL. Use https URLs for `COO_RPC_URL` and `COO_TX_INDEXER_URL`, list only the web app's https origins in `COO_CORS_ORIGINS` (never `*`), write booleans as `true`/`false`, and leave out `COO_SHARED_ALLOW_NO_CAPTCHA` (test only).

### Secrets

```bash
# /etc/coo-keeper/test11.secrets.env (never committed)
COO_KEEPER_MNEMONIC="word1 word2 … word24"
COO_TURNSTILE_SECRET=0x4AAAAAAA…
COO_CHALLENGE_SECRET=<openssl rand -hex 32>
COO_ALERT_WEBHOOK_URL=https://hooks.slack.com/…
```

Create it on the host with its final permissions before writing anything into it, e.g. `sudo install -m 0640 -o root -g coo /dev/null /etc/coo-keeper/test11.secrets.env`, then edit it with `sudoedit`. Do not leave copies elsewhere.

`COO_CHALLENGE_SECRET` is optional: with `COO_DATA_DIR` the keeper generates one and keeps it there.

### systemd

```ini
# /etc/systemd/system/coo-keeper@.service
[Unit]
Description=Coo keeper (%i)
Wants=network-online.target
After=network-online.target

[Service]
User=coo
Group=coo
EnvironmentFile=/etc/coo-keeper/%i.env
EnvironmentFile=/etc/coo-keeper/%i.secrets.env
ExecStart=/usr/local/bin/coo-keeper
Restart=always
RestartSec=3
NoNewPrivileges=true
ProtectSystem=strict
StateDirectory=coo-keeper/%i
StateDirectoryMode=0700
ProtectHome=true
PrivateTmp=true
MemoryMax=256M

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now coo-keeper@test11
```

- Both files are required: if one is missing, the instance does not start.
- `StateDirectory=coo-keeper/%i` creates `/var/lib/coo-keeper/<name>` (owner `coo`, mode `0700`); point `COO_DATA_DIR` at it. Pebble locks the directory, so keepers never share one. Deleting it is safe: the keeper re-indexes its backfill window, and rate limits and used challenges start over.
- `Restart=always` restarts a keeper 3 seconds after it exits, also after a configuration error: read `journalctl -u coo-keeper@<name>` when it keeps restarting.
- To upgrade, replace the binary and restart the instance, then check `/healthz` (see "Health and readiness").

Run **one keeper instance per key**: in-flight claims, rate limits, shared-link checks and the account sequence live in that process; a second instance doubles the limits and collides on sequence numbers.

### Ingress

Put the keeper behind a reverse proxy or tunnel that serves HTTPS (for example nginx, Caddy or Cloudflare Tunnel) and keep port 8095 closed to the outside. The keeper URL users see (`KEEPER_URL`, `VITE_KEEPER_URL`) is the proxy's https URL. The proxy must set `X-Forwarded-For` to the visitor's address (or append it) and must not buffer the event stream (server-sent events): the keeper sends `X-Accel-Buffering: no` on it, and long-lived responses must not time out early.

How the keeper finds the client address:

- `COO_TRUSTED_PROXIES` lists the proxies (IPs or CIDRs). Only a request from one of them has its forwarded address used, and `X-Forwarded-For` is read from the right, skipping trusted hops. With the proxy on the same host that is loopback only (`127.0.0.1/32,::1/128`).
- `COO_CLIENT_IP_HEADER` reads one header instead; use it only when nothing but the trusted proxy can reach the keeper.
- Without either, every direct peer counts as a proxy. The keeper refuses that combination off the dev chain when it is bound to a non-loopback address.

### What the keeper refuses at startup

Off the dev chain the keeper does not start when:

- `COO_KEEPER_MNEMONIC` is empty or is one of the `config/dev-accounts.json` keys;
- shared QR campaigns are on (`COO_SHARED`, default true) without Turnstile (`COO_TURNSTILE_SECRET` and `COO_TURNSTILE_SITEKEY`); `COO_SHARED_ALLOW_NO_CAPTCHA=true` is a test-only escape hatch and must not be set in production;
- `COO_TRUST_PROXY=true` without `COO_TRUSTED_PROXIES` while bound to a non-loopback address;
- `COO_CHALLENGE_SECRET` is set but shorter than 32 bytes;
- Turnstile is on for shared QR campaigns while `COO_TURNSTILE_HOSTNAMES` is `*`, or `COO_CORS_ORIGINS` is `*` (the default) and `COO_TURNSTILE_HOSTNAMES` is unset: the keeper would then accept tokens solved on any site;
- shared QR campaigns are on without `COO_DATA_DIR` (a restart would let recent challenges be replayed and reset the per-IP counts); with the test-only `COO_SHARED_ALLOW_NO_CAPTCHA=true` it only warns.

On any chain, `COO_KEEPER_MNEMONIC` without an explicit `COO_CHAIN_ID` stops the keeper. Off the dev chain it also waits, retrying with backoff, until the realm (and the tx-indexer, with `COO_INDEX_SOURCE=txindexer`) answers and reports the right chain id, and it warns when `COO_KEEPER_ADDR` is not a loopback address. On every chain it also warns, and still starts, when its account does not hold the keeper role: its claims would pay it no claim fee, and it could not gatekeep shared campaigns.

Boolean variables are parsed with Go's `strconv.ParseBool`: `true`/`false`, and also `1`/`0`, `t`/`f` or `TRUE`/`FALSE`; anything else stops the keeper instead of silently counting as false. Write `true` or `false` in the settings files.

### Health and readiness

- `GET /healthz` answers 200 whenever the process is up; the body carries the status (`ok`, `low_balance`, …), the balance and `indexedHeight`. Use it for liveness and for the health check after an upgrade: a keeper that is merely low on funds still answers 200, so a low balance does not fail a release.
- `GET /readyz` answers 503 while the balance is below `COO_MIN_BALANCE`. Point load-balancer readiness at it if you want traffic to move away from an unfunded keeper; do not wire it to restarts or rollbacks.

`curl https://keeper.example/v1/config` must show the same `realm` and `keeper` address you registered.

### Other settings

- `COO_REALM` must be the deployed path: it is part of every signed claim.
- `COO_MIN_CLAIM_FEE` (ugnot, default 0: any fee) refuses claims of campaigns whose claim fee is lower with `fee_too_low`, telling the recipient to claim with their own wallet; `COO_MAX_DEPOSIT` caps the storage deposit of one claim. `COO_MIN_CARD_LEN` is no longer read (ignored with a notice).
- `COO_MIN_BALANCE` (default 1 GNOT): below it claims are refused, `/readyz` answers 503 and the webhook alerts.
- A claim that passed simulation can still fail in its block (the link holder claims it with their own wallet first, the creator pauses the campaign or revokes the link) and the keeper pays its full fee. A campaign with `COO_FAIL_PER_CAMPAIGN` (default 3) such failures within `COO_FAIL_WINDOW` (1h), or a creator with `COO_FAIL_PER_CREATOR` (5) across its campaigns, is not relayed for `COO_FAIL_COOLDOWN` (1h): claims get `relay_paused` (503) and recipients claim with their own wallet. When `COO_BREAKER_FAILURES` (10) claims fail on chain within `COO_BREAKER_WINDOW` (10m) and they are at least `COO_BREAKER_RATIO` (0.25) of the claims that reached a block, every claim is refused for `COO_BREAKER_PAUSE` (5m) and the webhook alerts. A count of 0 turns its check off.
- A claim sent without a result before the timeout may still land: its link is answered `claim_in_progress` for a minute, so a retry cannot pay for a second transaction that would fail.
- `COO_GAS_FEE` (default `auto`): keep `auto`, which prices each transaction from the chain and honours `COO_MAX_GAS_PRICE`. A fixed fee (`50000ugnot`) is paid per transaction whatever its gas, ignores `COO_MAX_GAS_PRICE`, and must still meet the chain's minimum gas price for a full batch; a malformed value stops the keeper, and one above a non-zero `COO_MIN_CLAIM_FEE` logs a notice at startup.
- `COO_MAX_GAS_PRICE` (default: no cap) stops sending when the chain gas price, in ugnot per 1000 gas, goes above it. Keep the fee of a lone claim (gas price × its gasWanted; ~26–27M gas for a fixed claim) below the claim fee of the campaigns it relays (0.05 GNOT by default); batched claims cost far less per claim.
- Tokens must come from the web app's hosts (`COO_TURNSTILE_HOSTNAMES`, default: the `COO_CORS_ORIGINS` hosts).
- `COO_CHALLENGE_BIND_IP=true` ties shared-link challenges to the network that fetched them (off by default: phones that switch networks mid-solve must start over).
- `COO_LOG_LEVEL` (default `info`; `debug`, `warn`, `error`).
- `COO_MAX_STREAMS` (default 2000) and `COO_MAX_STREAMS_PER_IP` (default 4) cap the open event streams (SSE), in total and per client.
- Per-client limits count an IPv6 client by its /64; since one site may hold a whole /48, the /64s of one /48 together get `COO_IPV6_48_FACTOR` (default 8) times each limit (requests, shared claims per campaign, streams). 0 turns the /48 tier off.
- `COO_INDEX_RESET_AFTER` (default 5m): the indexer drops its stored events only when the source stays below its cursor this long, or at once when a block hash it indexed changed (a real chain reset).

The full variable list is in [interfaces.md](interfaces.md).

### Keeper economics

The keeper is paid by claim fees.

- Each campaign has a `claimFee` (ugnot per gift) fixed at creation from the realm setting (default 50,000 ugnot = 0.05 GNOT; 0..1,000,000; `SetClaimFee`). The creator deposits it for every gift, and `Claim` pays it to the submitter only if that account holds the keeper role. Keep the role on the keeper's account (`scripts/register-keeper.sh` grants it).
- Measured on a local gnodev (`-simulate only`, 400-character cards, a fixed ugnot link, a keeper holding the role), a claim uses about 26.0M gas in a 1-link campaign, 26.6M at 500 links and 27.0M at 2,101 links. At 1 ugnot per 1,000 gas that is about 0.027 GNOT; with the default 0.05 GNOT fee and about 2,400 ugnot of storage deposit, the keeper nets about +0.02 GNOT per claim. A shared claim locks about 4,000 ugnot of storage deposit for the claimant address instead.
- A recipient who claims with their own wallet pays the gas and no fee is paid; the campaign keeps it and `Close` refunds it to the creator. Fees go only to keeper-role accounts, because a recipient holding many links could otherwise claim them in one multi-message transaction and keep the fees above its gas.
- When set, `COO_MIN_CLAIM_FEE` refuses campaigns created with a lower fee (for example after a `SetClaimFee(0)`).
- A GRC20 gift to an address that never held the token creates its ≈2KB balance entry in the token realm, ≈0.17 GNOT of storage deposit paid by the keeper. Recipients who already hold the token cost nothing extra. The recipient gets that deposit back by emptying the balance (the token realm deletes an empty balance entry and the chain refunds its deposit to whoever deletes it), so claims to fresh addresses are a way to pull GNOT out of the keeper, not only a cost. `COO_ASSET_ALLOWLIST` limits which tokens are relayed, but cannot stop this for a listed token that has a faucet or a cheap supply.
- The keeper never closes or purges campaigns: the claim fees of the claims it submits are its only income. Storage refunds do not affect it, so a chain that withholds them (ugnot as a restricted denom) changes only the creator's Purge refund.

Restrict the tokens it relays with `COO_ASSET_ALLOWLIST` and list only tokens that are scarce to their holders (never one with a public faucet); recipients of other tokens claim with their own wallet, and the web app says so up front. A creator fee for allowlisted tokens may be introduced later. Watch the balance (`COO_MIN_BALANCE`, `COO_ALERT_WEBHOOK_URL`) and top it up.

## 5. Build and deploy the web app

The web app is a static SPA. Build it with the target chain's values (all public, bundled at build time):

```bash
cd web && VITE_CHAIN_ID=test11 VITE_RPC_URL=https://rpc.test11.testnets.gno.land \
  VITE_REALM=gno.land/r/jinoosss/rc2/coo VITE_KEEPER_URL=https://keeper.example \
  VITE_SITE_ORIGIN=https://<web domain> VITE_DEV_WALLET=false pnpm build
```

The output is `web/dist`. The keeper's `COO_CORS_ORIGINS` lists only the production origin(s). Preview builds belong to test deployments ([deploy-test.md](deploy-test.md)).

The build writes the Content-Security-Policy into `dist/_headers` from `VITE_RPC_URL` and `VITE_KEEPER_URL`. Check that the line is in `dist/_headers`. After deploying, connect Adena, sign and claim once, and confirm the browser console shows no `Content Security Policy` errors. `COO_CSP=report-only` at build time relaxes the policy; use it only to find the cause, then build again with the policy on. `COO_CSP=off` is refused on deployable builds (only previews and `COO_ALLOW_DEV_DEFAULTS` builds accept it).

### Build variables

```
VITE_CHAIN_ID=test11
VITE_RPC_URL=https://rpc.test11.testnets.gno.land
VITE_KEEPER_URL=https://<keeper host>
VITE_REALM=gno.land/r/jinoosss/rc2/coo
VITE_SITE_ORIGIN=https://<web domain>
VITE_DEV_WALLET=false
```

- The build fails if `VITE_CHAIN_ID`, `VITE_RPC_URL` or `VITE_KEEPER_URL` is missing: without them the app would point at a local dev chain and keeper. `VITE_REALM` defaults to `gno.land/r/jinoosss/coo` and must equal the keeper's `COO_REALM`; claims signed for another realm fail. The web derives the realm's address (the GRC20 Approve spender) from this path and refuses to create or top up if the chain reports another one. For a build that is not deployed (CI), `COO_ALLOW_DEV_DEFAULTS=1` allows the local defaults. A Cloudflare preview build (`WORKERS_CI=1` with a `WORKERS_CI_BRANCH` other than `COO_PRODUCTION_BRANCH`, default `chain/dev`) has its own build variables and only warns about missing ones. `VITE_DEV_WALLET=true` fails the build on any chain other than `dev`.
- `VITE_SITE_ORIGIN` (optional, recommended in production) is the site's canonical origin. Link URLs and the link-key message always name it, and on any other origin (PR previews, `*.workers.dev`) creating, registering and recovering links is blocked. Without it, links are tied to whatever origin the page is served from, so links made on a preview address cannot be recovered on the real domain.
- `VITE_SITE_URL` (optional) is the absolute base of link-preview image URLs (`og:image`); it defaults to `VITE_SITE_ORIGIN`. With neither, the image URL stays relative and some crawlers show no preview image.
- `VITE_MAX_GAS_PRICE` (optional; a deployable build without it warns) is the highest chain gas price, in ugnot per 1000 gas, at which the app sends wallet transactions (the unit of the keeper's `COO_MAX_GAS_PRICE`; e.g. `3`). Above it the app sends nothing and tells the user to try later. A value that is not a positive number with at most 6 decimals fails the build.
- `COO_HSTS_INCLUDE_SUBDOMAINS=true` (optional, build only) adds `includeSubDomains` to `Strict-Transport-Security`. Set it only if every subdomain of the site's domain serves HTTPS: browsers then refuse plain HTTP on all of them for a year.
- `VITE_DEV_WALLET` must be `false`. Add the web origin to the keeper's `COO_CORS_ORIGINS`.
- Changing a value requires a new build.

### Deploy to Cloudflare Workers

`web/wrangler.jsonc` is an example config: a Worker named `coo-web` that serves `./dist` as static assets. Copy it, set `name` to your Worker, and deploy the built `dist` from `web/` (wrangler is pinned in `web/package.json`, so the deploy uses that version):

```bash
cd web && npx wrangler deploy --config <your config>   # or plain `npx wrangler deploy` with web/wrangler.jsonc
```

Deploy from a reviewed commit, and build again for every chain: the values are baked into the bundle.

- Path routing (`history.pushState`): `"not_found_handling": "single-page-application"` in `web/wrangler.jsonc` serves `index.html` for unknown paths (`/c/…`, `/claim#…`), so client routes survive a reload.
- Response headers are in `web/public/_headers` (no framing, `no-referrer`, HSTS, Permissions-Policy, long cache for `/assets`).
- The build writes a Content-Security-Policy into `dist/_headers` (`web/src/lib/csp.ts`). Scripts may load only from this site (no inline script), and claim pages (`/c/*`) get a policy of their own that also allows Cloudflare Turnstile (`_headers` detaches the site policy there with `! Content-Security-Policy`). Requests (`connect-src`) may go to this site, `VITE_RPC_URL`, `VITE_KEEPER_URL` and the token logo list (read-only GETs under `raw.githubusercontent.com/onbloc/gno-token-resource/main/`); images may also be `data:` URLs or come from that list; the only frame, and the only inline styles, are Turnstile's, on claim pages; framing, `<base>`, forms and plugins are refused. The browser keeps unclaimed link secrets in localStorage: the policy narrows where injected script could send them, it does not replace keeping script out. If a wallet or another tool breaks, build with `COO_CSP=report-only` (the browser only logs violations), then put the policy back on. `COO_CSP=off` is refused on deployable builds.

### Other static hosts

Any static host works if it does the same: serve `web/dist`, answer unknown paths with `index.html`, and send the headers of `dist/_headers` (including the two Content-Security-Policy variants, site and `/c/*`). The headers apply only where `_headers` is served (Cloudflare); another host must set them itself.

## 6. First-run checklist

1. `ConfigJSON()`: right `chainId`, `feeCollector` (= treasury), fees, `cardLen`, `claimFee` and `sharedClaimsPerHour`; `access.Admin()` is your key.
2. `IsKeeper(addr)` is true and `KeeperURL(addr)` is the keeper's URL; `/v1/config` of the keeper reports the same realm.
3. With any account (or an allowlisted one when creation is closed): create a small campaign in the web app, register links, open one in a private window, claim. The keeper's balance should grow by the claim fee minus the gas, and the campaign's `feeReserve` drop by one fee.
4. Close the campaign from the web app (the unpaid claim fees come back with the unclaimed gifts; it purges right after, refunding the storage deposit to you).
5. Keeper: `/healthz` answers 200 with `status: ok`, the keeper is not reachable on port 8095 from outside the host, and its settings file holds no secret.
6. Treasury: if fees are set, `treasury.Balance()` grows with each campaign. Withdraw with the manager key:
   `gnokey maketx call -pkgpath gno.land/r/jinoosss/rc2/coo/treasury -func Withdraw -args g1to… -args 1000000 -args "memo" …`

## Later administration

| Task                         | Call (Coo realm unless noted)                                      |
| ---------------------------- | ------------------------------------------------------------------ |
| Allow / remove a creator     | `AddCreator(addr)`, `RemoveCreator(addr)`, `SetOpenCreation(bool)` |
| Service fees                 | `SetFees(campaignUgnot, perGiftUgnot)`                             |
| Card size of new campaigns   | `SetCardLength(n)` (0..4096, default 400; the creator's storage deposit per link, ≈100 ugnot per char) |
| Claim fee of new campaigns   | `SetClaimFee(ugnot)` (0..1,000,000, default 50,000; existing campaigns keep theirs) |
| Shared QR hourly limit       | `SetSharedClaimsPerHour(n)` (1..10,000, default 300; every shared campaign at once) |
| Emergency stop               | `SetHalted(true)` (Close, Purge, RevokeLink, Extend, SetPaused, SetGatekeeper and Sweep keep working) |
| Re-apply the config file     | `scripts/deploy.sh <ns> --configure-only`                          |
| Retire a keeper              | `scripts/register-keeper.sh --keeper g1… --unregister`             |
| Recover stray funds          | `Sweep(asset, to, 0)`: only what the realm holds beyond the gift reserves (`ReservesJSON`) |
| Hand over the admin seat     | access `ProposeAdmin(addr)`, then `AcceptAdmin()` signed by `addr` |
| Roles                        | access `GrantRole(id, addr)`, `RevokeRole(id, addr)`: 1 keeper (admin or governance), 2 treasury manager and 3 governance (admin) |

## Releases of the reference deployment

This repository runs the reference deployment of Coo through chain branches; the deployment itself, with its secrets, lives in a separate private deployment repository. This repository holds no deploy secret, only a token that may trigger that repository.

- Merging to `main` deploys nothing. A reviewed `main` commit is promoted with a fast-forward push: `git push origin main:chain/dev` (dev.gnoswap), then the same commit to `chain/onyx` (onyx).
- On a push to `chain/dev` or `chain/onyx`, `.github/workflows/deploy-dispatch.yml` sends a `repository_dispatch` (chain, commit, branch) to the deployment repository. It needs the secret `DEPLOY_DISPATCH_TOKEN` and the variable `DEPLOY_REPO`; without them it logs a notice, and the deployment repository still picks the branch up on its next scheduled check.
- The deployment repository deploys the contracts (every contract change under the next namespace, `.../rcN`, since a path can be published only once), the keeper and the web app, and updates the realm path the keeper and the web use.
- Mainnet releases are planned to come from tags on `chain/mainnet`.
- Treat write access to the chain branches as deploy access, and protect them.
- `.github/workflows/secret-scan.yml` runs gitleaks (`.gitleaks.toml`) on pushes to `main` and `chain/**` and on every pull request; `config/dev-accounts.json` is allowlisted because its dev keys are public on purpose.

To run your own deployment, follow sections 1 to 6 by hand, or automate them the same way from a repository you control.
