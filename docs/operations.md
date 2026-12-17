# Operating Coo

**English** | [한국어](operations.ko.md)

A reference for running Coo on a gno.land chain: the realm settings to apply after the contracts are deployed, the keeper's environment variables and the web app's build variables. It assumes no particular hosting: the keeper is one Go binary configured only through `COO_*` environment variables, and the web app builds to static files.

Placeholders such as `<keeper address>` and `https://keeper.example` stand for your own values.

## 1. After deploying the contracts

The eight packages are listed in [architecture.md](architecture.md) ("Contracts"). Their paths are written in the code (`scripts/paths.sh namespace`; `nym-coogift777` on `main`) and published as written. To deploy under another namespace, move the code there first with `scripts/paths.sh set <ns>`: every package path, import and test vector changes with it. The keeper's `COO_REALM` and the web app's `VITE_REALM` must name the deployed Coo realm (`gno.land/r/<ns>/coo`). A path can be published only once per chain, so a new version goes under a new path.

Each chain branch declares the paths deployed on its chain. `scripts/promote.sh chain/<name>` promotes a `main` commit: it moves the paths to the branch's namespace (or a new one with `--namespace`/`--next` when the contracts changed, since a deployed path cannot take new code), runs the contract tests and pushes a fast-forward.

### State right after deployment

| Setting | Value | Where |
| ------- | ----- | ----- |
| Admin | The account that published the access realm (the deployer) | access realm |
| Roles `keeper` (1), `treasury_manager` (2), `governance` (3) | Empty | access realm |
| Role grantors | `keeper`: the admin or `governance` members. `treasury_manager` and `governance`: the admin only. Fixed at deployment. | access realm |
| `openCreation` | `true`: anyone may create campaigns | Coo realm |
| Creator allowlist | Empty | Coo realm |
| Service fees (`campaignFee`, `linkFee`) | `0`, `0` ugnot | Coo realm |
| `feeCollector` | The treasury realm's address | Coo realm |
| `cardLen` | `400` characters | Coo realm |
| `claimFee` | `50,000` ugnot (0.05 GNOT) | Coo realm |
| `sharedClaimsPerHour` | `300` | Coo realm |
| `halted` | `false` | Coo realm |
| Keeper list | Empty | Coo realm |

Check it with the Coo realm's `ConfigJSON()` (`feeCollector` must equal the treasury's `Address()`) and the access realm's `IsAdmin(<deployer address>)`, `RoleSize(id)` and `RoleGrantor(id)`.

### Recommended order

| Step | Call | Why |
| ---- | ---- | --- |
| 1. Close creation (optional) | `SetOpenCreation(false)`, then `AddCreator(<creator address>)` for each creator | Close first, so nobody outside the allowlist creates in between. The admin and `governance` members may always create. |
| 2. Service fees (optional) | `SetFees(<campaign fee>, <per-gift fee>)` | Defaults to no service fee. Fees go to the fee collector at creation and top-up. |
| 3. Campaign defaults (optional) | `SetCardLength(n)`, `SetClaimFee(ugnot)`, `SetSharedClaimsPerHour(n)` | Only if the defaults do not fit. They apply to campaigns created afterwards (`sharedClaimsPerHour` applies to every shared campaign at once). |
| 4. Treasury manager | access `GrantRole(2, <treasury manager address>)` | The only role that can withdraw service fees. Use a key other than the admin's. |
| 5. Keeper | access `GrantRole(1, <keeper address>)`, then `RegisterKeeper(<keeper address>, "https://keeper.example")` | The role makes the keeper eligible for claim fees and lets it gatekeep shared QR campaigns. The listing publishes its URL (`KeeperURL`, `KeepersJSON`); it needs the role first. |
| 6. Governance (optional) | access `GrantRole(3, <governance address>)` | Operators (accounts or a governance realm) who share the settings and manage keepers without holding the admin seat. |
| 7. Hand over the admin seat | access `ProposeAdmin(<multisig or governance realm address>)`, then `AcceptAdmin()` signed by that address | Do this last, so the deployer key sets everything up and then leaves. Check that `IsAdmin(<deployer address>)` is `false` afterwards. |

### Function reference

Coo realm (`gno.land/r/<ns>/coo`):

| Function | Who may call | Default and range | Notes |
| -------- | ------------ | ----------------- | ----- |
| `SetOpenCreation(open)` | admin or governance | `true` | `false` limits creation to the allowlist, the admin and `governance` members. |
| `AddCreator(addr)` / `RemoveCreator(addr)` | admin or governance | empty | Removing a creator leaves its campaigns as they are. |
| `SetFees(campaignFee, linkFee)` | admin or governance | `0`, `0`; not negative, and `campaignFee + 10,000 × linkFee` must not overflow | Service fee = `campaignFee + maxClaims × linkFee` ugnot (TopUp: `addClaims × linkFee`). |
| `SetFeeCollector(addr)` | **admin only** | the treasury realm | Redirects future service fees. Cannot be the Coo realm. |
| `SetCardLength(n)` | admin or governance | `400`; `0`–`4096` (`0`: no cards) | Sets the creator's storage deposit per link (about 100 ugnot per character at 100 ugnot per byte), which a single-use claim refunds to its signer for the card. New campaigns only. |
| `SetClaimFee(ugnot)` | admin or governance | `50,000`; `0`–`1,000,000` | Paid per claim to a submitter holding the keeper role. Each campaign keeps the fee it was created with. |
| `SetSharedClaimsPerHour(n)` | admin or governance | `300`; `1`–`10,000` | Claims one shared campaign takes per one-hour window, for every shared campaign at once. Bounds what a compromised gatekeeper can pay out before the creator pauses or moves the campaign. |
| `SetHalted(halted)` | admin or governance | `false` | Emergency stop of claims, `AddLinks`, `TopUp` and `CreateCampaign`. `Close`, `Purge`, `RevokeLink`, `Extend`, `SetPaused`, `SetGatekeeper` and `Sweep` keep working. |
| `RegisterKeeper(addr, url)` / `UnregisterKeeper(addr)` | admin or governance | empty | `addr` must hold the keeper role first. `url` is `http://` or `https://`, at most 256 printable characters (`""` registers it without a URL). Registering again changes only the URL. Unregistering keeps the role. |
| `Sweep(asset, to, amount)` | **admin only** | — | Sends only what the realm holds of `asset` beyond its reserves (coins sent to it directly, tokens credited by an issuer). `amount ≤ 0` sweeps all of it. Never touches gifts or unpaid claim fees. |

Access realm (`gno.land/r/<ns>/coo/access`):

| Function | Who may call | Notes |
| -------- | ------------ | ----- |
| `ProposeAdmin(addr)` | admin | Names the next admin. A new proposal replaces the previous one; `""` cancels it. Proposals do not expire. |
| `AcceptAdmin()` | the proposed address | Takes the seat; the previous admin loses it. |
| `GrantRole(id, addr)` / `RevokeRole(id, addr)` | the admin, or a member of the role's grantor | `1` keeper (admin or governance), `2` treasury_manager (admin), `3` governance (admin). |
| `RenounceRole(id, addr)` | the role holder | `addr` is its own address. |
| `AddRole(label)` / `SetRoleLabel(id, label)` | admin | Adds a role granted by the admin only, or renames one. |

Treasury realm (`gno.land/r/<ns>/coo/treasury`): `Withdraw(to, amount, memo)` and `WithdrawToken(tokenKey, to, amount, memo)`, `treasury_manager` members only.

Every address argument must be lowercase bech32.

### Recommendations

- **Keep the admin on a multisig or a governance realm.** A leaked admin key can grant itself `treasury_manager` and withdraw; the separate manager role only protects against a leaked manager key.
- **Governance cannot take over.** Its members share the settings and grant or revoke the keeper role, but cannot move the admin seat, add governance members, grant `treasury_manager`, set the fee collector or sweep. The admin revokes a leaked governance key with `RevokeRole(3, <address>)`.
- **Retire a keeper with `RevokeRole(1, <keeper address>)`.** Revoking the role stops its claim fees and its shared QR gatekeeping at once; `UnregisterKeeper` only removes the listing. Creators move their shared campaigns to another keeper with `SetGatekeeper`.
- **Fee and card changes are safe for creators.** The web app sends the card length and claim fee it showed the creator (`expectedCardLen`, `expectedClaimFee`), so a change made in between fails the creation instead of raising its cost.
- **Neither the admin nor governance can touch campaign funds.** Only a campaign's creator can close it and get the refund.

## 2. Keeper settings

The keeper reads only environment variables (`keeper/internal/config/config.go`). The defaults suit the local `dev` chain; any other chain id turns on the safety checks listed below.

### Chain and identity

| Variable | Default | Meaning | Production |
| -------- | ------- | ------- | ---------- |
| `COO_CHAIN_ID` | `dev` | Chain id. The keeper does not start if the realm reports another one. Must be set explicitly whenever `COO_KEEPER_MNEMONIC` is set. Off the dev chain the keeper serves nothing until the realm answers (retrying from 1 s, doubling up to 30 s). | Set it. |
| `COO_RPC_URL` | `http://127.0.0.1:26657` | gno.land RPC for reads, simulation and claims. | An `https://` endpoint of the chain. |
| `COO_REALM` | the realm of the code (`gno.land/r/nym-coogift777/coo` on `main`) | The Coo realm path. It is part of every signed claim, so it must equal the web app's `VITE_REALM`. | The deployed realm path. |
| `COO_KEEPER_MNEMONIC` | the dev `keeper` key, on the dev chain only | The keeper account's mnemonic. Required off the dev chain; the public mnemonics of `config/dev-accounts.json` are refused there. | A fresh key used only by this keeper, funded with a few GNOT. Pass it through the environment from a file only the keeper can read; never on a command line or in a repository. |

Run one keeper process per key: the account sequence, in-flight claims, rate limits and shared QR checks live in that process.

### Placement and clients

| Variable | Default | Meaning | Production |
| -------- | ------- | ------- | ---------- |
| `COO_KEEPER_ADDR` | `:8095` | Listen address (`:8095` is every interface). Off the dev chain a non-loopback address logs a notice. | `127.0.0.1:8095` behind an HTTPS reverse proxy. |
| `COO_CORS_ORIGINS` | `*` | Allowed browser origins (comma-separated). Also the default for `COO_TURNSTILE_HOSTNAMES`. | The web app's `https://` origin(s) only, never `*`. |
| `COO_TRUST_PROXY` | `false` | Use the client address a proxy forwards (by default the last `X-Forwarded-For` hop). IPv6 clients are counted per /64 and per /48. | `true` behind a proxy. |
| `COO_TRUSTED_PROXIES` | (none: every direct peer) | Proxy IPs or CIDRs (comma-separated). Only requests from them have their forwarded address used, and `X-Forwarded-For` is read from the right, skipping these hops. With two proxy tiers, list both. | The proxy's addresses (`127.0.0.1/32,::1/128` for a proxy on the same host). |
| `COO_CLIENT_IP_HEADER` | (none: `X-Forwarded-For`) | A header the trusted proxy sets to the client address. Used only with `COO_TRUST_PROXY=true`. | Only when nothing but the trusted proxy can reach the keeper. |
| `COO_RATE_LIMIT_PER_MIN` | `30` | `GET /v1/challenge` and `POST /v1/claims` per client per minute (token bucket; `0`: off). `make keeper` runs with 600. | Default. |
| `COO_READ_RATE_LIMIT_PER_MIN` | `300` | Event reads and stream connections per client per minute (token bucket; `0`: off). Each limiter keeps at most 100,000 clients; when they are all in use, a new client shares an allowance of 4 times the limit with its network (IPv4 /24, IPv6 /32). | Default. |
| `COO_MAX_STREAMS` / `COO_MAX_STREAMS_PER_IP` | `2000` / `4` | Concurrent event streams (SSE) in total and per client. `0` uses the default. | Default. |
| `COO_IPV6_48_FACTOR` | `8` | The /64s of one IPv6 /48 together get this many times each per-client limit (requests, shared claims, streams). `0` turns the /48 tier off. | Default. |
| `COO_CLAIM_TIMEOUT` | `90s` | Total time for one claim request (chain reads, queue, sending). Each transaction also has 60 s from leaving the queue. | Default. |
| `COO_LOG_LEVEL` | `info` | `debug`, `info`, `warn` or `error` (an invalid value falls back to `info`). | `info`. |

The proxy must pass the client address in `X-Forwarded-For` (or the header named by `COO_CLIENT_IP_HEADER`) and must not buffer or time out the event stream early (the keeper sends `X-Accel-Buffering: no` on it).

### Shared QR gatekeeper

| Variable | Default | Meaning | Production |
| -------- | ------- | ------- | ---------- |
| `COO_SHARED` | `true` | Gatekeep shared QR campaigns that name this keeper. | `true` with Turnstile and `COO_DATA_DIR`, or `false`. |
| `COO_TURNSTILE_SECRET` / `COO_TURNSTILE_SITEKEY` | (none) | Cloudflare Turnstile keys. Set both or neither. Required off the dev chain while `COO_SHARED=true`. | Set both; keep the secret with the mnemonic. |
| `COO_TURNSTILE_HOSTNAMES` | the hosts of `COO_CORS_ORIGINS` | Site hosts a Turnstile token may come from. `*` (or `COO_CORS_ORIGINS=*` without this) disables the check, which is refused off the dev chain. | Leave unset with explicit `COO_CORS_ORIGINS`. |
| `COO_SHARED_ALLOW_NO_CAPTCHA` | `false` | Accept shared campaigns without Turnstile off the dev chain. | Never set. Test only. |
| `COO_CHALLENGE_SECRET` | stored in `COO_DATA_DIR`, else random per start | HMAC key of the challenges. When set it must be at least 32 bytes. | Unset with `COO_DATA_DIR` (generated once and kept), or 32+ random bytes (e.g. 64 hex characters). |
| `COO_CHALLENGE_BIND_IP` | `false` | Tie a challenge to the client network that fetched it. Phones that switch networks must start over. | Optional. |
| `COO_POW_BITS` | `18` | Proof-of-work difficulty in bits (`0` means 18; above 32 is refused). | Default. |
| `COO_SHARED_PER_IP` / `COO_SHARED_IP_WINDOW` | `3` / `24h` | Shared claims per client per campaign within the window (`0`: no limit). | Default. |
| `COO_DATA_DIR` | (none: memory only) | pebble store for indexed events and the cursor, used challenges, per-client claim counts and the challenge secret. Required off the dev chain while `COO_SHARED=true`. One keeper per directory; deleting it only re-indexes the backfill window. At startup the keeper sets the directory (and any directory in it) to 0700 and its files to 0600, and creates its own files 0600; off the dev chain it does not start when the directory stays open to others. | Set it, on persistent storage readable only by the keeper. |

### Claim costs and relaying

| Variable | Default | Meaning | Production |
| -------- | ------- | ------- | ---------- |
| `COO_GAS_FEE` | `auto` | `auto` prices each transaction at the chain gas price × 1.2 and honours `COO_MAX_GAS_PRICE`. A fixed amount (`50000ugnot`) is paid per transaction whatever its gas, ignores `COO_MAX_GAS_PRICE` and must still meet the chain's minimum for a full batch. | `auto`. |
| `COO_MAX_GAS_PRICE` | `5` | Highest chain gas price, in ugnot per 1000 gas (`3`, `2.5`), at which the keeper sends; `0` removes the cap. The keeper reads the gas price every `COO_GAS_PRICE_INTERVAL`. Above the cap new claims get `relay_paused` (reason `gas_price_high`) and queued claims wait until the price is back at or under it, or until their request times out; recipients can claim with their own wallet meanwhile. | Set it so a lone claim (gasWanted × gas price × 1.2; a single-use ugnot claim uses about 27M gas) stays below what it earns: the claim fee of the campaigns it relays, plus the card refund of a single-use link. |
| `COO_MIN_CLAIM_FEE` | `0` (any fee) | Refuse campaigns whose `claimFee` (ugnot) is lower, with `fee_too_low`; recipients claim with their own wallet. | The lowest claim fee that still repays a lone claim at your `COO_MAX_GAS_PRICE`. |
| `COO_ASSET_ALLOWLIST` | (none: every asset) | GRC20 token keys this keeper relays (comma-separated); ugnot always. Others get `asset_not_served`. | List only tokens that are scarce to their holders, never one with a faucet or cheap supply (see "Economics"). |
| `COO_BATCH_MAX` | `2` | Claims per transaction (1–50; `1`: no batching). When a transaction of several claims fails, in simulation or on chain, its claims are sent again one per transaction, each checked again first (relay status, failure budget, claim end margin). | Default. |
| `COO_MAX_DEPOSIT` | (none: the chain's default) | Storage deposit cap per claim message, a positive amount of ugnot (`1000000ugnot`); any other value stops the keeper. Unset, claim messages carry no cap and the chain's default deposit limit applies. | An operating choice that depends on how the deployment is run: which assets it relays and how much storage deposit the keeper may put up per claim. For example, an address receiving a GRC20 token for the first time makes the keeper lock about 0.2 GNOT in the token realm. |
| `COO_CLAIM_END_MARGIN` | `30s` | Claims of a campaign whose claim period ends within this margin are refused with `inactive`, on arrival and again when they leave the queue: sent that late, a claim can pass simulation and still reach a block after the end. `0s` turns it off. | Default. |
| `COO_GAS_WANTED` / `COO_GAS_WANTED_GRC20` | `40000000` / `50000000` | Gas cap per ugnot / GRC20 claim, not what a claim costs. The keeper asks for the simulated gas + 20% + 0.5M within this cap, and the chain charges the fee for all of it, used or not. | Default. |

### On-chain failure budget

| Variable | Default | Meaning |
| -------- | ------- | ------- |
| `COO_FAIL_PER_CAMPAIGN` / `COO_FAIL_PER_CREATOR` | `3` / `5` | A campaign / creator with this many claims failing on chain within `COO_FAIL_WINDOW` is not relayed for `COO_FAIL_COOLDOWN` (`relay_paused`). `0` turns it off. |
| `COO_FAIL_WINDOW` / `COO_FAIL_COOLDOWN` | `1h` / `1h` | Counting window and pause. Must be above 0. |
| `COO_BREAKER_FAILURES` | `10` | When this many claims fail on chain within `COO_BREAKER_WINDOW` and they are at least `COO_BREAKER_RATIO` of the claims that reached a block, every claim is refused for `COO_BREAKER_PAUSE` and the webhook alerts. `0` turns it off. |
| `COO_BREAKER_WINDOW` / `COO_BREAKER_RATIO` / `COO_BREAKER_PAUSE` | `10m` / `0.25` / `5m` | Window, ratio (above 0, at most 1) and pause of the breaker. |

The defaults suit production; the counts live in memory and start over on restart. See [interfaces.md](interfaces.md) ("On-chain failure budget").

### Balance and alerts

| Variable | Default | Meaning | Production |
| -------- | ------- | ------- | ---------- |
| `COO_MIN_BALANCE` | `1000000` (1 GNOT) | Below this balance claims get `relay_paused` (reason `low_balance`) and `/readyz` answers 503 (`/healthz` stays 200). `0` turns it off. | At least the default; raise it to cover a busy hour of gas. |
| `COO_BALANCE_INTERVAL` | `30s` | How often the balance is checked. | Default. |
| `COO_BALANCE_FAILURES` | `3` | Failed balance checks in a row after which the balance counts as unreadable (1–100). Off the dev chain claims then get `relay_paused` (reason `balance_unknown`) and `/readyz` answers 503 (`status: balance_unknown`) until a check succeeds; on the dev chain the keeper only warns. Only the native `ugnot` coin counts as the balance. | Default. |
| `COO_ROLE_INTERVAL` | `60s` | How often the keeper checks that its account holds the keeper role (`IsKeeper`). Without it new claims get `relay_paused` (reason `no_keeper_role`) and queued claims wait until the role is back. Must be above 0. | Default. |
| `COO_GAS_PRICE_INTERVAL` | `10s` | How often the keeper reads the chain gas price for `COO_MAX_GAS_PRICE`. Must be above 0. | Default. |
| `COO_ALERT_WEBHOOK_URL` | (none) | Webhook for low balance, a balance that cannot be read, recovery, an open breaker, and the keeper role lost or back (body `{"text","content"}`: Slack and Discord formats). A low or unreadable balance alerts again every 6 hours. | Set it; treat it as a secret. |

### Event indexer

| Variable | Default | Meaning | Production |
| -------- | ------- | ------- | ---------- |
| `COO_INDEXER` | `true` | Index Coo events and serve them (`/events`, SSE). | `true`: the dashboard uses it. |
| `COO_INDEX_SOURCE` | `rpc` | `rpc` scans blocks over `COO_RPC_URL`; `txindexer` reads ranges of Coo transactions from a gnolang tx-indexer's GraphQL API. Both give the same events and `txHash`; reads and claims always use the RPC. | `txindexer` when the chain has a tx-indexer (lighter on the RPC), else `rpc`. |
| `COO_TX_INDEXER_URL` | (none) | Required with `txindexer`: a GraphQL endpoint (`https://indexer.example/graphql/query`) or a base URL (`/graphql/query` is appended). Its chain id must equal `COO_CHAIN_ID`. | An `https://` endpoint of the same chain. |
| `COO_INDEX_INTERVAL` | `2s` | Poll interval. | Default. |
| `COO_INDEX_BACKFILL` | `2000` | Recent blocks scanned when the store is empty (ignored when `COO_DATA_DIR` holds a cursor). | Default. |
| `COO_INDEX_RESET_AFTER` | `5m` | How long the source may stay below the indexed height, when no block hash can decide, before the stored events are dropped as a reset chain. A changed block hash drops them at once. | Default. |
| `COO_EVENT_RETENTION` | `4320h` (180 days) | Events older than this are dropped hourly (`0`: keep forever). | Default. |

### Startup checks and value formats

Off the dev chain the keeper does not start when:

- `COO_KEEPER_MNEMONIC` is empty or a `config/dev-accounts.json` key;
- `COO_SHARED=true` without Turnstile or without `COO_DATA_DIR` (the test-only `COO_SHARED_ALLOW_NO_CAPTCHA=true` lets both pass);
- Turnstile is on and no site host is known (`COO_TURNSTILE_HOSTNAMES=*`, or `COO_CORS_ORIGINS=*` without it);
- `COO_CHALLENGE_SECRET` is shorter than 32 bytes;
- `COO_DATA_DIR` cannot be made private to the keeper's user (directory 0700, files 0600);
- `COO_TRUST_PROXY=true` or `COO_CLIENT_IP_HEADER` is set without `COO_TRUSTED_PROXIES` while `COO_KEEPER_ADDR` is not loopback.

The dev chain allows them (some log a warning). On every chain a mnemonic without an explicit `COO_CHAIN_ID` stops the keeper.

- Booleans (`COO_TRUST_PROXY`, `COO_INDEXER`, `COO_SHARED`, `COO_CHALLENGE_BIND_IP`, `COO_SHARED_ALLOW_NO_CAPTCHA`) use Go's `strconv.ParseBool` (`true`/`false`, `1`/`0`, …); any other value stops the keeper. Empty means the default.
- A negative count or duration, or a gas cap of 0 or less, stops the keeper. So does a `COO_MAX_DEPOSIT` that is not a positive amount of ugnot.
- `COO_CLOSE_INTERVAL`, `COO_CLOSE_GRACE`, `COO_GAS_WANTED_CLOSE` and `COO_MIN_CARD_LEN` are no longer read; if set, the keeper logs a notice and ignores them.

### Keeper role

The keeper's account must hold the keeper role (`GrantRole(1, <keeper address>)`, section 1). Without it the realm pays it no claim fee and it cannot be a shared campaign's gatekeeper, so the keeper relays no claims: it checks the role at startup and every `COO_ROLE_INTERVAL`, answers new claims with `relay_paused` (reason `no_keeper_role`) and holds queued ones until the role is granted again, and alerts when the role goes and comes back. `GET /v1/status` shows the current state. List its URL with `RegisterKeeper` so clients find it, and check that `https://keeper.example/v1/config` reports the same `realm` and `keeper` address.

### Economics

- The keeper pays the gas of every claim it submits. The realm repays it with the campaign's claim fee, which the creator deposits for every gift, only while the keeper's account holds the keeper role. The claim of a single-use link (fixed or sealed) also deletes the link's message card, and the VM refunds that storage deposit to the signer.
- What a claim costs: the keeper asks for gasWanted = the simulated usage + 20% + 0.5M, and the chain charges the fee for all of gasWanted, used or not; with `COO_GAS_FEE=auto` the fee is gasWanted × gas price × 1.2. A single-use ugnot claim uses about 27M gas on a local gnodev ([interfaces.md](interfaces.md), "Storage layout and costs"), so it costs about 40,000 ugnot at 1 ugnot per 1,000 gas.
- What it earns: the claim fee (50,000 ugnot by default) plus the card refund (about 100 ugnot per card character; 37,500 ugnot measured for the default 400-character card). A shared claim earns no card refund and pays the storage deposit of the claimant address (about 4,000 ugnot), so it nets close to nothing at the default fee. Batched claims cost less gas per claim.
- A recipient who claims with their own wallet pays the gas and gets the card refund, and no fee is paid; the creator gets the fee back on close.
- On a chain that withholds storage refunds (ugnot as a restricted denom), the keeper earns only the claim fee.
- A GRC20 gift to an address that never held the token costs the keeper about 0.17 GNOT of storage deposit in the token realm, which the recipient can recover by emptying the balance. Keep `COO_ASSET_ALLOWLIST` to scarce tokens.
- The keeper never closes or purges campaigns; claim fees and card refunds are its only income. Watch its balance (`COO_MIN_BALANCE`, `COO_ALERT_WEBHOOK_URL`) and top it up.

## 3. Web build variables

The web app is a static single-page app. Its settings are read at build time and bundled, so they are all public and a change needs a new build. `web/.env.example` lists them; `make web` (the dev server) reads `web/.env.development` (local gnodev), and a `web/.env.local` overrides it.

| Variable | Required | Default (dev server) | Meaning | Recommendation |
| -------- | -------- | -------------------- | ------- | -------------- |
| `VITE_CHAIN_ID` | yes | `dev` | Chain id the app signs for. | The chain's id. |
| `VITE_RPC_URL` | yes | `http://127.0.0.1:26657` | RPC for reads, simulation and transaction waits. Also allowed by the Content-Security-Policy. | An `https://` endpoint. |
| `VITE_KEEPER_URL` | yes | `http://127.0.0.1:8095` | Keeper API. Also allowed by the Content-Security-Policy. | `https://keeper.example`; add the site origin to the keeper's `COO_CORS_ORIGINS`. |
| `VITE_REALM` | no | the realm of the code (`gno.land/r/nym-coogift777/coo` on `main`) | Coo realm path; must equal the keeper's `COO_REALM`. The GRC20 `Approve` spender is derived from it, and the app refuses to create or top up if `ConfigJSON().address` differs. | Set it whenever the realm is deployed under another path. |
| `VITE_SITE_ORIGIN` | no | (the origin serving the page) | The site's canonical origin (scheme and host only). Link URLs and the link-key message name it, and creating, registering and recovering links is blocked on any other origin. | Set it, e.g. `https://coo.example`. Without it, links made on another address (a staging site) cannot be recovered on the real domain. |
| `VITE_SITE_URL` | no | `VITE_SITE_ORIGIN` | Absolute base of the share image (`og:image`) that link unfurls show: an `https://` URL, optionally with a path, without credentials, query or fragment. With neither set the URL stays relative and some crawlers show no image. | Leave unset when `VITE_SITE_ORIGIN` is set. |
| `VITE_MAX_GAS_PRICE` | no (a build without it warns) | (no cap) | Highest chain gas price, in ugnot per 1000 gas (`3`, `2.5`; at most 6 decimals), at which the app sends wallet transactions. | Set it. |
| `VITE_DEV_WALLET` | no | `true` in `.env.development` | `true` bundles the dev wallets (public mnemonics); the build refuses it on any chain but `dev`. | `false`. |

Build-only settings (read by `web/vite.config.ts`, never bundled):

| Variable | Default | Meaning | Recommendation |
| -------- | ------- | ------- | -------------- |
| `COO_CSP` | `enforce` | `report-only` sends the policies as `Content-Security-Policy-Report-Only`; `off` drops them and is refused unless `COO_ALLOW_DEV_DEFAULTS` is set. | `enforce`; `report-only` only to find what a policy breaks. |
| `COO_HSTS_INCLUDE_SUBDOMAINS` | `false` | `true` adds `includeSubDomains` to `Strict-Transport-Security`: browsers then refuse plain HTTP on every subdomain of the site's domain for a year. | Only if you control the whole domain and every subdomain serves HTTPS. |
| `COO_ALLOW_DEV_DEFAULTS` | (off) | `1` or `true` lets a build fall back to the local defaults (CI, local checks). | Never for a build you serve. |
| `COO_WEB_PORT` | `5175` | Port of the local Vite servers. | Local only. |
| `COO_WEB_HOST` | `localhost` | Where the local Vite servers (`make web`, `pnpm dev`, `pnpm preview`) listen. Unset, only this machine can open the app; `all` listens on every network interface (to open it from a phone on the same network), and any other value is a host name or IP address to bind. | Leave unset; set `all` only on a network you trust, while you need it. |

`pnpm build` (also run by `make build`) fails when `VITE_SITE_ORIGIN`, `VITE_SITE_URL` or `VITE_MAX_GAS_PRICE` is malformed or `VITE_DEV_WALLET=true` on a chain other than `dev`, and, without `COO_ALLOW_DEV_DEFAULTS`, when `VITE_CHAIN_ID`, `VITE_RPC_URL` or `VITE_KEEPER_URL` is missing.

### Build output

- `web/dist` holds the static files: `index.html`, content-hashed files under `/assets` and the public files. No source maps are produced.
- `web/dist/_headers` holds the response headers to serve with them, from `web/public/_headers`: `X-Frame-Options: DENY`, `Cross-Origin-Opener-Policy: same-origin`, `nosniff`, `no-referrer`, HSTS, `Permissions-Policy`, a long cache for `/assets`, and the Content-Security-Policy the build fills in from `VITE_RPC_URL` and `VITE_KEEPER_URL` (one for the site, one for claim pages `/c/*`, which also allows Cloudflare Turnstile).
- Search engines index only a mainnet build (`VITE_CHAIN_ID=gnoland-1`). A build for any other chain adds `X-Robots-Tag: noindex, nofollow` to every page in `_headers`; on every chain, claim pages (`/c/*`) and the manage and print pages of a campaign are sent with it. `web/dist/robots.txt` allows crawling, so crawlers read those headers; a mainnet build with `VITE_SITE_ORIGIN` set also writes `web/dist/sitemap.xml` (the home page) and names it there.
- Serve `index.html` for unknown paths (client routes such as `/c/<id>`) and send the headers of `_headers`. A static host that does not read the `_headers` format must set the same headers itself.
- After a release, open a claim page and the create page and check that the browser console shows no Content-Security-Policy errors.
