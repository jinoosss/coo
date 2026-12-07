# Coo 🐦✉️ — Gifts you send as links

**English** | [한국어](README.ko.md)

Coo is a **link gift** service on gno.land.

- A creator deposits GNOT or a GRC20 token and creates one secret link per gift (or a single shared QR code).
- Whoever opens a link receives the gift, with no wallet balance and no gas.
- Gifts that are never claimed are refunded to the creator when the campaign is closed.

Each link is a single-use ed25519 key. The recipient signs with the link secret, the realm verifies the signature against the registered public key, and the gift is sent. A keeper server submits the claim and pays the gas; the realm pays it back with the campaign's claim fee, which the creator deposits for every gift. A claim the recipient sends from their own wallet pays no fee, and the creator gets it back on close.

```
creator ──CreateCampaign(+deposit)──▶  realm  ◀──Claim(signed)── keeper ◀── POST /v1/claims ── recipient (browser)
        ──AddLinks(public keys)────▶     │                          │
                                         └── events ──▶ indexer ──SSE──▶ dashboard (live alerts, chart)
```

## Highlights

- **Four campaign modes**: same gift, lucky gifts (random amounts sealed on chain until claimed), gifts by amount, and one shared QR for many people (bot-protected by the keeper).
- **GNOT and GRC20** gifts (tokens registered in grc20reg; `Approve` and `CreateCampaign` in one transaction).
- **No gas for recipients**: the keeper relays and batches claims; recipients can always self-claim with their own wallet instead.
- **Recoverable links**: every link and PIN is derived from one wallet signature per campaign, so a lost browser recovers them by signing again.
- **PIN links and encrypted message cards**: a link and its PIN travel separately; each link carries the creator's message, readable only by its holder.
- **Creator control**: revoke links, add gifts, extend, pause, replace a shared QR, and close for a refund at any time. Nobody else can close a campaign or touch its funds.
- **Live dashboard**: event indexer and SSE for toasts, browser notifications and a claim chart.

See the [service overview](docs/overview.md) for every feature and the costs.

## Documentation

| Document | Contents |
| -------- | -------- |
| [Service overview](docs/overview.md) ([한국어](docs/overview.ko.md)) | Roles, the life of a gift, features, campaign management, costs. |
| [Architecture](docs/architecture.md) ([한국어](docs/architecture.ko.md)) | Contracts, keeper and web; on-chain state; claim relay; indexer; deployment topology. |
| [Security](docs/security.md) ([한국어](docs/security.ko.md)) | How links are created, stored, claimed and managed; threat model; known limitations; checklists. |
| [Interfaces](docs/interfaces.md) ([한국어](docs/interfaces.ko.md)) | Link format, key derivation, signed messages, realm API, events, keeper HTTP API, environment variables. |
| [Production deployment](docs/deploy.md) ([한국어](docs/deploy.ko.md)) | `scripts/deploy.sh`, keeper registration, the keeper on a server, the web app on Cloudflare, first-run checklist. |
| [Test deployment](docs/deploy-test.md) ([한국어](docs/deploy-test.ko.md)) | Local gnodev, the shared dev.gnoswap network, web previews. |
| [Adena checklist](docs/adena-checklist.md) ([한국어](docs/adena-checklist.ko.md)) | Manual release test checklist for the Adena wallet. |

Every document has an English version and a Korean version (`*.ko.md`); keep both in sync when changing one.

## Repository layout

| Directory | Contents |
| --------- | -------- |
| `contracts/p/jinoosss/coo/*/v0` | Pure packages: `fault` (error codes), `linkkey` (signatures, seals), `campaign` (domain rules), each with unit tests. |
| `contracts/p/jinoosss/coo/v0` | Pure package: packed storage (imported as `storage`), with unit tests. |
| `contracts/p/jinoosss/access/v0` | Pure package: access manager (admin, roles). |
| `contracts/r/jinoosss/coo` | Coo realm (`gno.land/r/jinoosss/coo`): auth, deposits/payouts, keeper registry, events; filetests `z1`–`z5`. |
| `contracts/r/jinoosss/coo/access` | Access realm: admin; keeper, treasury manager and governance roles. |
| `contracts/r/jinoosss/coo/treasury` | Treasury realm: collects service fees; the treasury manager role withdraws. |
| `keeper/` | Go keeper: pre-checks, gas sponsorship (batched submission), shared QR gatekeeper, balance monitor, indexer, SSE. |
| `web/` | React + Vite web app: create, dashboard, print, mobile claim page. |
| `scripts/` | gnodev, bootstrap, smoke, deployment (`deploy.sh`) and keeper registration (`register-keeper.sh`). |
| `config/` | Deploy settings (`deploy.env`), laptop keeper profile (`dev-gnoswap.env`), server keeper profiles (`server/`). |
| `docs/` | The documents above. |

## Quick start

Requirements:

- `gno`, `gnodev`, `gnokey` (in `~/go/bin`), built from gno master `4c8ca191a` or newer (`make install` in a gno checkout). The keeper links the same gno version; an older gnodev rejects its transactions.
- Go 1.26+
- Node `^20.19` or `22.12`+ (22 recommended) and pnpm. `make` picks a matching version installed with nvm, or stops with an `nvm install 22` hint.

There are two ways to run it.

| Mode            | Chain                                         | Keeper & web | Wallet                          |
| --------------- | --------------------------------------------- | ------------- | ------------------------------- |
| (a) All local   | local gnodev (`dev`)                          | this machine  | dev wallets (alice, …) or Adena |
| (b) dev.gnoswap | shared gnoswap dev network (`dev.gnoswap`)    | this machine  | Adena                           |

### (a) All local

Run each in its own terminal:

```bash
make chain        # 1: gnodev (RPC 127.0.0.1:26657, gnoweb :8898)
make bootstrap    #    once per fresh chain: allowlist the dev creator alice, register the dev keeper
make keeper      # 2: keeper on :8095 (http://127.0.0.1:8095 here, http://<LAN address>:8095 from a phone)
make web          # 3: web at http://localhost:5175
```

`make keeper` and `make keeper-gnoswap` listen on every interface (`:8095`) on purpose, so a phone on the same LAN can open claim links during local testing. A server keeper binds `127.0.0.1` behind Cloudflare Tunnel instead ([docs/deploy.md](docs/deploy.md)).

Then in the browser:

1. `Connect wallet` → pick `alice` (dev wallet).
2. Create a campaign and deposit in `New campaign`.
3. Press `Generate & register` on the dashboard. One signature derives the links.
4. Open one link in a private window.
5. Enter any `g1…` address and claim.

To try GRC20, use `gno.land/r/demo/defi/foo20.FOO` on the dev chain. Call the foo20 `Faucet` first to get tokens.

### (b) dev.gnoswap (shared dev network)

The chain is the shared gnoswap dev network; only the keeper and web run locally. This is a test setup: [docs/deploy-test.md](docs/deploy-test.md) covers it in full, with the settings that are test only.

- RPC: `https://dev.rpc.gnoswap.io` (chain id `dev.gnoswap`; for gnokey use `-remote https://dev.rpc.gnoswap.io:443`)
- tx-indexer: `https://dev.indexer.gnoswap.io/graphql/query` (GraphQL). The keeper indexer reads events here instead of scanning blocks over RPC (`COO_INDEX_SOURCE=txindexer`). qeval reads and claim submission still use the RPC.
- Gas price (`auth/gasprice` 1ugnot/1000gas) and storage price (100ugnot/byte) match gnodev, so the default fees apply.
- No public gnoweb is known yet (the web app does not link to gnoweb).
- It is a shared network: **never** use the keys in `config/dev-accounts.json` (their mnemonics are public).

You need:

1. **A deploy key** (`DEPLOY_KEY`): your gnokey key, only for the first deployment (8 packages: ≈21 GNOT storage deposit + 8 × 1 GNOT gas fee ≈ 29 GNOT, estimated from gnodev). The deploying key becomes the admin of the access realm, which governs the Coo realm and the treasury; it holds no role. dev.gnoswap has namespace checks (`r/sys/names`) disabled, so anyone can deploy under any namespace; once deployed, the realm is shared.
2. **A keeper mnemonic**: a fresh key (`gnokey generate`) funded with a few GNOT. A claim costs about 0.02–0.25 GNOT, and claims are refused below 1 GNOT (`COO_MIN_BALANCE`).
3. **Creator addresses**: the Adena addresses that will create campaigns. Nothing to do by default: anyone may create. If creation is closed (`OPEN_CREATION=false`), allowlist them with `CREATORS` at deploy time or later via the admin's `AddCreator`.

Deploy (once) and register the keeper. `NAMESPACE` defaults to `jinoosss` and may have sub-paths (`jinoosss/rc2` → `gno.land/r/jinoosss/rc2/coo`, `gno.land/p/jinoosss/rc2/coo/campaign/v0`, …); every package path is rewritten in a staging copy. See [docs/deploy-test.md](docs/deploy-test.md) for this setup and [docs/deploy.md](docs/deploy.md) for the deploy scripts in detail.

```bash
make deploy-gnoswap DEPLOY_KEY=mykey NAMESPACE=jinoosss/rc2                  # simulate only (dry run)
make deploy-gnoswap DEPLOY_KEY=mykey NAMESPACE=jinoosss/rc2 BROADCAST=1      # deploy (confirm by typing the chain id)
make register-keeper-gnoswap DEPLOY_KEY=mykey NAMESPACE=jinoosss/rc2 \
  KEEPER=g1keeper… KEEPER_URL=https://keeper.example BROADCAST=1
gnokey query vm/qeval --data 'gno.land/r/jinoosss/rc2/coo.ConfigJSON()' -remote https://dev.rpc.gnoswap.io:443
```

Pass the same `NAMESPACE` to the keeper and web so the signed messages match (`make keeper-gnoswap NAMESPACE=jinoosss/rc2`, `make web-gnoswap NAMESPACE=jinoosss/rc2`). On chains with namespace checks (e.g. the official testnets), the first path element must be registered in `r/sys/names` to the deploy key's address. Local gnodev (`make chain`) always loads the repository paths (`jinoosss`).

Skip this step if the realm is already deployed. Check with the `ConfigJSON()` query above (`invalid package` means it is not there yet).

Run the keeper and web:

```bash
cp config/dev-gnoswap.env.local.example config/dev-gnoswap.env.local   # once; fill in COO_KEEPER_MNEMONIC
make keeper-gnoswap   # 1: keeper on :8095 (config/dev-gnoswap.env + .env.local; test only)
make web-gnoswap       # 2: web at http://localhost:5175 (Vite mode gnoswap = web/.env.gnoswap)
```

- `config/dev-gnoswap.env` is a laptop profile with public, test-only settings (committed; never shipped to a server). Secrets live only in the gitignored `config/dev-gnoswap.env.local`. Both are parsed as `KEY=VALUE` lines, not run as shell.
- `make keeper-gnoswap` refuses to start if the mnemonic is empty or is a dev-accounts key.
- If you deployed the realm elsewhere, pass `NAMESPACE=<name>`, or set the same value as `COO_REALM` in `config/dev-gnoswap.env.local` and `VITE_REALM` in `web/.env.gnoswap.local`.
- `web/.env.local`, if present, overrides the mode file. Move it aside when running against dev.gnoswap.
- If Adena does not know the `dev.gnoswap` network, the web asks it to add and switch when connecting.
- If `indexedHeight` in `curl http://127.0.0.1:8095/healthz` keeps increasing, the keeper is following the tx-indexer.

## Tests

```bash
make test         # realm (gno test + filetests) + keeper (go test) + web (tsc, vitest)
make lint         # contracts (gno lint) + golangci-lint for the Go modules (config: keeper/.golangci.yaml)
make e2e          # e2e against a running chain and keeper (5 scenarios)
make smoke        # on-chain smoke test using only gnokey (after bootstrap)

# Optional read-only check against a live tx-indexer: polls the last 2000 blocks. Zero Coo events is normal.
cd keeper && COO_LIVE_TX_INDEXER_URL=https://dev.indexer.gnoswap.io COO_LIVE_CHAIN_ID=dev.gnoswap \
  go test ./internal/adapter/txindexer -run TestLive -v -count=1
```

The e2e suite covers five scenarios:

1. **GNOT, same gift**
   - Keeper-submitted claim to a new address with a derived link.
   - A reused request is rejected.
   - The txHash recorded by the indexer matches the claim response.
   - A card size or claim fee other than the realm's current one is rejected at creation.
   - Message cards open only with their link; the card stays after the claim, and the keeper is paid one claim fee.
   - Revoke, self-claim (no claim fee), pause, third-party close rejection, unpaid claim fees refunded on close, data deletion on close, invariants.
2. **GRC20 lucky gifts**
   - Approve and Create in one transaction.
   - Registering amounts without a seal is rejected; before a claim, `LinkJSON` shows amount `0` and only the seal.
   - Claims with a wrong amount or missing salt are rejected.
   - Concurrent claims each receive their own amount (keeper batching path).
   - TopUp, Extend, refund on close.
3. **Shared QR**
   - A claim without proof is rejected.
   - Solving the PoW makes the claim succeed.
   - A second claim from the same address is rejected.
   - Direct submission by a non-gatekeeper is rejected.
   - The 4th request from the same IP gets 429.
4. **PIN**: signing without the PIN is rejected; signing with the scrypt seed succeeds.
5. **v2 link keys**: the campaign's key nonce is stored in its options, and that campaign's own signature recovers its links.

## Deployment

- **[docs/deploy.md](docs/deploy.md)**: production. Deploy the packages with `scripts/deploy.sh` (dry run first), register the keeper with `scripts/register-keeper.sh`, run the keeper as a service behind a reverse proxy or tunnel, then build the web app and deploy it with wrangler (or any static host).
- **[docs/deploy-test.md](docs/deploy-test.md)**: local gnodev, dev.gnoswap and web previews, with the relaxed test-only settings.
- Reference deployment: merging to `main` deploys nothing. A push to `chain/dev` (dev.gnoswap) or `chain/onyx` (onyx) triggers a separate deployment repository that deploys the contracts, keeper and web app ([docs/deploy.md](docs/deploy.md), "Releases of the reference deployment").

```bash
cp config/deploy.local.env.example config/deploy.local.env   # NAMESPACE, CHAIN_ID, RPC_URL, DEPLOY_KEY, KEEPER…
scripts/deploy.sh --dry-run
scripts/deploy.sh
scripts/register-keeper.sh
```

The web app and keeper settings are listed in [docs/interfaces.md](docs/interfaces.md) and explained in [docs/deploy.md](docs/deploy.md).

## Notes

- `config/dev-accounts.json` contains **local development only** mnemonics. Never fund them on a public network. The keeper refuses to start with the dev `keeper` mnemonic on a non-dev chain.
- Keep secrets such as mnemonics only in `*.env.local` files (gitignored). Only `.example` files are committed.
- CI scans pushes to `main` and `chain/**` and every pull request for committed secrets with gitleaks (`.gitleaks.toml`); the public dev keys in `config/dev-accounts.json` are allowlisted.
- The web dev wallet is bundled only when `VITE_DEV_WALLET=true`, and offered only on the `dev` chain (a build with it on another chain fails). It is on in `.env.development` and excluded from production builds.
