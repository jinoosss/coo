# Coo 🐦✉️ — Gifts you send as links

**English** | [한국어](README.ko.md)

[![Coo home page on desktop and a gift claim page on a phone](docs/images/coo-preview.png)](https://coo-onyx-1.coo-app.workers.dev)

> **Live demo**: <https://coo-onyx-1.coo-app.workers.dev> (gno.land testnet `onyx-1`)
>
> **Try a gift**: open a test link and enter any `g1…` address (or connect Adena). The gift arrives with no balance and no gas.
>
> - [GNOT gift](https://coo-onyx-1.coo-app.workers.dev/c/3#k=zlam7uqQEKtMVEMcJaRziaHtRnEfXcA-NzdsiderkBI)
> - [GNS gift](https://coo-onyx-1.coo-app.workers.dev/c/5#k=Jek2k92SsVxRXKPWgzlhMd39dhHzF-acva2oEUb8Fak) (GRC20)
>
> Both are shared QR campaigns on testnet: each address claims once per campaign while gifts last.

Coo is a **link gift** service on gno.land.

- A creator deposits GNOT or a GRC20 token and creates one secret link per gift (or a single shared QR code).
- Whoever opens a link receives the gift, with no wallet balance and no gas.
- Gifts that are never claimed are refunded to the creator when the campaign is closed.

Each link is a single-use ed25519 key. The recipient signs with the link secret, the realm verifies the signature against the registered public key, and the gift is sent. A keeper server submits the claim and pays the gas; the realm pays it back with the campaign's claim fee, which the creator deposits for every gift, and the claim of a single-use link also deletes the link's message card, whose storage deposit the chain refunds to the keeper. A claim the recipient sends from their own wallet pays no fee (the creator gets it back on close), but the recipient gets the card refund against their gas.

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
| [Security](docs/security.md) ([한국어](docs/security.ko.md)) | How links are created, stored, claimed and managed; threat model. |
| [Interfaces](docs/interfaces.md) ([한국어](docs/interfaces.ko.md)) | Link format, key derivation, signed messages, realm API, events, keeper HTTP API, storage layout and costs. |
| [Operations](docs/operations.md) ([한국어](docs/operations.ko.md)) | Settings after deploying the contracts (admin, roles, fees), keeper environment variables, web build variables. |

Every document has an English version and a Korean version (`*.ko.md`); keep both in sync when changing one.

## Repository layout

| Directory | Contents |
| --------- | -------- |
| `contracts/p/nym-coogift777/coo/*/v0` | Pure packages: `fault` (error codes), `linkkey` (signatures, seals), `campaign` (domain rules), each with unit tests. |
| `contracts/p/nym-coogift777/coo/v0` | Pure package: packed storage (imported as `storage`), with unit tests. |
| `contracts/p/nym-coogift777/access/v0` | Pure package: access manager (admin, roles). |
| `contracts/r/nym-coogift777/coo` | Coo realm (`gno.land/r/nym-coogift777/coo`): auth, deposits/payouts, keeper registry, events; filetests `z1`–`z5`. |
| `contracts/r/nym-coogift777/coo/access` | Access realm: admin; keeper, treasury manager and governance roles. |
| `contracts/r/nym-coogift777/coo/treasury` | Treasury realm: collects service fees; the treasury manager role withdraws. |
| `keeper/` | Go keeper: pre-checks, gas sponsorship (batched submission), shared QR gatekeeper, balance monitor, indexer, SSE. |
| `web/` | React + Vite web app: create, dashboard, print, mobile claim page. |
| `scripts/` | Local development: gnodev (`dev-chain.sh`), `bootstrap.sh`, `smoke.sh`. Package paths: `paths.sh` (namespace of the code, `set`), `promote.sh` (main to a chain branch). |
| `config/` | `dev-accounts.json`: public keys for the local dev chain only. |
| `docs/` | The documents above. |

## Quick start

Requirements:

- `gno`, `gnodev`, `gnokey` (in `~/go/bin`), built from gno `v1.9.0` (`git checkout v1.9.0`, then `make install` in the gno checkout). The keeper links the same gno version; an older gnodev rejects its transactions.
- Go 1.26+
- Node `^20.19` or `22.12`+ (22 recommended) and pnpm. `make` picks a matching version installed with nvm, or stops with an `nvm install 22` hint.

### Local chain, keeper and web

Run each in its own terminal:

```bash
make chain        # 1: gnodev (RPC 127.0.0.1:26657, gnoweb :8898)
make bootstrap    #    once per fresh chain: allowlist the dev creator alice, register the dev keeper
make keeper      # 2: keeper on :8095 (http://127.0.0.1:8095 here, http://<LAN address>:8095 from a phone)
make web          # 3: web at http://localhost:5175
```

`make keeper` listens on every interface (`:8095`) on purpose, so a phone on the same LAN can open claim links during local testing. A keeper that serves real users binds `127.0.0.1` behind an HTTPS reverse proxy instead ([docs/operations.md](docs/operations.md)).

Then in the browser:

1. `Connect wallet` → pick `alice` (dev wallet).
2. Create a campaign and deposit in `New campaign`.
3. Press `Generate & register` on the dashboard. One signature derives the links.
4. Open one link in a private window.
5. Enter any `g1…` address and claim.

To try GRC20, use `gno.land/r/demo/defi/foo20.FOO` on the dev chain. Call the foo20 `Faucet` first to get tokens.

## Tests

```bash
make test         # realm (gno test + filetests) + keeper (go test) + web (tsc, vitest)
make lint         # contracts (gno lint) + golangci-lint for the Go modules (config: keeper/.golangci.yaml)
make e2e          # e2e against a running chain and keeper (5 scenarios)
make smoke        # on-chain smoke test using only gnokey (after bootstrap)

# Optional read-only check against a live tx-indexer: polls the last 2000 blocks. Zero Coo events is normal.
cd keeper && COO_LIVE_TX_INDEXER_URL=https://indexer.example COO_LIVE_CHAIN_ID=<chain id> \
  go test ./internal/adapter/txindexer -run TestLive -v -count=1
```

The e2e suite covers five scenarios:

1. **GNOT, same gift**
   - Keeper-submitted claim to a new address with a derived link.
   - A reused request is rejected.
   - The txHash recorded by the indexer matches the claim response.
   - A card size or claim fee other than the realm's current one is rejected at creation.
   - Message cards open only with their link; the claim deletes the card, and the keeper is paid one claim fee.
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

## Running Coo

Running Coo on a gno.land chain takes three parts: the eight contract packages, a keeper and the static web app.

- **Contracts**: publish the packages in the order listed in [docs/architecture.md](docs/architecture.md) ("Contracts"). The deploying account becomes the admin; then set the roles, the keeper and the fees as described in [docs/operations.md](docs/operations.md).
- **Keeper**: build it (`make build` writes `.data/bin/coo-keeper`) and run it with the `COO_*` variables in [docs/operations.md](docs/operations.md) ("Keeper settings").
- **Web app**: build it with the `VITE_*` variables in [docs/operations.md](docs/operations.md) ("Web build variables") and serve `web/dist` with its `_headers` from any static host.

## Notes

- `config/dev-accounts.json` contains **local development only** mnemonics. Never fund them on a public network. The keeper refuses to start with any of them on a non-dev chain.
- Keep secrets such as mnemonics only in `*.env.local` files (gitignored). Only `.example` files are committed.
- CI scans pushes and pull requests for committed secrets with gitleaks (`.gitleaks.toml`); the public dev keys in `config/dev-accounts.json` are allowlisted.
- The web dev wallet is bundled only when `VITE_DEV_WALLET=true`, and offered only on the `dev` chain (a build with it on another chain fails). It is on in `.env.development` and excluded from production builds.
