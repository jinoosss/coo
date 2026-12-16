# Architecture

**English** | [한국어](architecture.ko.md)

Coo has three parts that keep one contract between them:

- **Contracts** (`contracts/`): Gno packages and realms on gno.land. They hold the funds, the link public keys and every rule.
- **Keeper** (`keeper/`): a Go server that submits claims for recipients, gatekeeps shared QR campaigns and indexes realm events.
- **Web** (`web/`): a React + Vite single-page app for creators and recipients. It derives link keys and signs claims in the browser.

The chain is the source of truth. The keeper and the web hold no authority over funds: the realm checks every signature and every caller itself. The formats the three parts share (link URL, key derivation, signed messages, realm calls, keeper API) are specified in [interfaces.md](interfaces.md); changing one of them means changing all three parts.

## System overview

```mermaid
flowchart LR
  subgraph Browser
    C[Creator<br/>web app + Adena]
    R[Recipient<br/>claim page]
  end
  subgraph Keeper["Keeper (Go)"]
    API[HTTP API]
    SUB[Claim submitter<br/>batching]
    IDX[Event indexer]
    DB[(pebble<br/>COO_DATA_DIR)]
  end
  subgraph Chain["gno.land"]
    COO[r/&lt;ns&gt;/coo]
    ACC[r/&lt;ns&gt;/coo/access]
    TRE[r/&lt;ns&gt;/coo/treasury]
    TOK[GRC20 token realms]
  end
  TXI[tx-indexer<br/>GraphQL, optional]

  C -- "CreateCampaign / AddLinks / Close / Purge (signed by wallet)" --> COO
  C -- "vm/qeval, simulate" --> COO
  R -- "POST /v1/claims (link-key signature)" --> API
  R -. "self-claim with own wallet" .-> COO
  API --> SUB -- "Claim (keeper tx)" --> COO
  COO -- "IsAdmin / IsAuthority / HasRole" --> ACC
  COO -- "service fees" --> TRE
  COO -- "TransferFrom / Transfer" --> TOK
  COO -- events --> IDX
  TXI -. events .-> IDX
  IDX --> DB
  API -- "events, SSE" --> C
```

```
creator ──CreateCampaign(+deposit)──▶  realm  ◀──Claim(signed)── keeper ◀── POST /v1/claims ── recipient (browser)
        ──AddLinks(public keys)────▶     │                          │
                                         └── events ──▶ indexer ──SSE──▶ dashboard (live alerts, chart)
```

## Contracts

Eight packages, deployed in this order. `<ns>` is the namespace, written in the code itself: `nym-coogift777` on `main` and `chain/mainnet`, the path deployed on each test chain on its `chain/*` branch (`scripts/paths.sh namespace` prints it). Contracts are published exactly as written; `scripts/paths.sh set <ns>` moves the code to another namespace and `scripts/promote.sh` does that when promoting `main` to a chain branch.

| Package | Kind | Responsibility |
| ------- | ---- | -------------- |
| `gno.land/p/<ns>/access/v0` | pure | `access.Manager`: admin in an `ownable.Ownable` (two-step hand-over) and numbered roles, each granted by the admin or the members of its grantor role. |
| `gno.land/p/<ns>/coo/fault/v0` | pure | Error codes; the realm panics with `coo: <code>: <detail>`. |
| `gno.land/p/<ns>/coo/linkkey/v0` | pure | Link-key cryptography: public key normalization, the claim message and ed25519 verification, the sealed-amount commitment (`SealCommit`). |
| `gno.land/p/<ns>/coo/campaign/v0` | pure | Domain model: `Campaign` and `Link`, rules (`Check*`), state transitions, fees, input validation, `AddLinks` entry parsing. |
| `gno.land/p/<ns>/coo/v0` | pure | Storage (imported as `storage`): campaigns and indexes, packed links, cards and claimants, per-asset reserves. |
| `gno.land/r/<ns>/coo/access` | realm | Permissions of the Coo realm and the treasury: admin; `keeper` (1), `treasury_manager` (2) and `governance` (3) roles. |
| `gno.land/r/<ns>/coo/treasury` | realm | Receives the service fees; the treasury manager withdraws. |
| `gno.land/r/<ns>/coo` | realm | The public API: authentication, asset movement (ugnot and GRC20 behind one `Asset` interface), keeper registry, events, JSON queries, `Render`. |

### Layering inside the Coo realm

```mermaid
flowchart TB
  API["r/coo — crossing functions<br/>caller identity (cur.Previous), payments, assets, events, JSON"]
  RULES["p/coo/campaign/v0 — rules and transitions"]
  STORE["p/coo/v0 — packed storage"]
  KEY["p/coo/linkkey/v0 — signatures, seals"]
  FAULT["p/coo/fault/v0 — error codes"]
  ACCESS["r/coo/access — admin, roles"]
  API --> RULES --> FAULT
  API --> STORE --> RULES
  API --> KEY --> FAULT
  API -- read only --> ACCESS
```

- The realm decides **who** may act (the transaction signer or the calling realm, from `cur.Previous()`) and **moves funds**. The `campaign` package decides **whether** an action is allowed. The `storage` package applies the transition and re-checks what protects funds, panicking with `invariant` if it does not hold.
- Every claim follows "effects before interactions": storage is updated before the gift is paid.
- The access realm is a separate realm so the admin seat and roles can be shared by the Coo realm and the treasury. Both only read it (`IsAdmin`, `IsAuthority`, `HasRole`).
- Deployed packages cannot be changed. A new version is deployed under a new path (e.g. a new namespace or `.../v1`).

### Realm file layout

The three realms (`coo`, `coo/access`, `coo/treasury`) split their code the same way. Domain entry points keep their own files (`campaign.gno`, `claim.gno`, `admin.gno`, `keepers.gno`, `assets.gno`, `funds.gno`); the rest is shared:

| File | Holds |
| --- | --- |
| `init.gno` | Package doc, `init` and the initial state |
| `states.gno` | State variables, their types and helpers that read them |
| `query.gno` | Read-only queries that return plain values |
| `json.gno` | JSON encoding and the queries that return JSON |
| `render.gno` | `Render` |
| `asserts.gno` | `assert*`, `must*` and input checks |
| `emits.gno` | Event types and `emit*` functions |
| `utils.gno` | Small helpers: own address, error formatting, time, paging |

Each file has a matching `_test.gno`. No realm hard-codes its own path or address: `init` reads them from `cur.PkgPath()` and `cur.Address()`.

### On-chain state

- **Campaign**: creator, title, asset, mode, pot, amount per claim, max claims, deadline, gatekeeper, options, card length, claim fee, counters (links, revoked, claimed, claimed amount), gift reserve, unpaid claim fees (fee reserve), the hourly claim window of a shared campaign, status.
- **Link buckets**: a campaign's links are packed into fixed-width strings in a few tree nodes instead of one object per link: sorted public key, state flag (`0` open, `1` claimed, `r` revoked), the seal and paid amount (sealed mode), and a 90-char claim record (recipient, keeper, time). A claim rewrites its whole bucket, so buckets stay small: up to 128 gifts a campaign uses one bucket, up to 2,048 it uses 16 by the first hex char of the public key, and above that 256 by the first two hex chars (a TopUp that crosses a threshold moves the links). A bucket holds at most 256 keys, revoked ones included.
- **Claim records are pre-allocated** as blanks when links are registered, so the creator pays their storage deposit and a claim only overwrites them. The keeper pays almost no deposit (about 24 bytes for a fixed claim, far less than the card the same claim deletes), and a creator who purges gets back only the deposit they paid.
- **Message cards**: one fixed-size encrypted card per link (base64url text right-padded with `.`; AddLinks rejects anything else), 16 cards per node. A claim of a single-use link (fixed or sealed) deletes its card, and the chain refunds the card's storage deposit to the transaction signer: the keeper, on top of the claim fee, or the recipient on a self-claim. A shared link has one card for all its recipients, which stays until `Purge`, and nothing is stored per shared gift at creation. `RevokeLink` deletes a card and `Purge` deletes the rest after close; only the creator calls them, so that deposit goes back to the creator.
- **Shared claimants**: a sorted address set (split 32 ways, by the address's last char, above 128 gifts), pre-allocated by the creator at creation so a claim adds only 40 bytes (≈4,000 ugnot, paid by the gatekeeper and returned to the creator by `Purge`).
- **Claim fees**: each campaign keeps the `claimFee` it was created with and a fee reserve of the fees not paid yet. A claim relayed by an account with the keeper role (for a recipient other than itself) takes one fee out and pays it to that account; a self-claim or a claim from an account without the role pays none. `Close` refunds what is left to the creator (`refundedFee`).
- **Shared claim window**: a shared campaign counts its claims in a one-hour window that starts at the first claim after the previous window ended (`windowStart`, `windowClaims`). Once it holds `sharedClaimsPerHour` claims, further claims fail with `rate_limited` until the window ends. The window is fixed rather than sliding, so two consecutive windows can take up to twice the limit within one hour.
- **Reserves**: per-asset totals of open campaigns' gifts, with their unpaid claim fees counted in ugnot. `Sweep` can move only what the realm holds beyond them; `IsSolvent` and `ReservesJSON` report them.

Byte-level details and measured costs: [interfaces.md](interfaces.md), "Storage layout and costs".

## Keeper

The keeper is a single Go binary (`keeper/cmd/coo-keeper`) in a ports-and-adapters layout:

| Directory | Contents |
| --------- | -------- |
| `internal/domain` | Claims, campaigns, cards, errors, client IP keys, URL redaction. No I/O. |
| `internal/port` | Interfaces the services use: `ChainReader`, `Submitter`, `BlockSource`, `RangeEventSource`, `EventStore`, `GuardStore`, `CaptchaVerifier`, `Alerter`. |
| `internal/service` | Use cases: claims (pre-checks, shared QR guard), the on-chain failure budget and breaker, the balance monitor, the event indexer, an in-memory event store. |
| `internal/adapter/gno` | RPC client, `vm/qeval` reader, claim submitter (simulate, sign, broadcast, batch), gas price, blocks. |
| `internal/adapter/txindexer` | Event source from a gnolang tx-indexer (GraphQL). |
| `internal/adapter/httpapi` | HTTP API, CORS, rate limits, client IP resolution, SSE. |
| `internal/adapter/store` | pebble store for events, cursor, used challenges, per-IP counters and the challenge secret. |
| `internal/adapter/turnstile`, `alert` | Cloudflare Turnstile verification, webhook alerts (Slack/Discord format). |
| `internal/config`, `bootstrap` | `COO_*` environment parsing with startup safety checks, wiring. |

### Claim relay

```mermaid
sequenceDiagram
  participant B as Recipient browser
  participant K as Keeper
  participant C as Chain (r/coo)
  B->>B: read #k= secret, derive link key<br/>(PIN: scrypt)
  B->>B: sign coo:claim:v1|chain|realm|id|recipient|keeper
  B->>K: POST /v1/claims
  K->>K: format, balance gate, failure budget,<br/>local signature check, PoW challenge
  K->>C: vm/qeval campaign, link (claimed? revoked? seal?)
  K->>K: queue (batch up to COO_BATCH_MAX)
  K->>C: simulate
  K->>C: broadcast_tx_sync (Claim × n)
  K->>C: poll tx result
  C-->>K: Claimed events
  K-->>B: {txHash, height, amount}
```

- **Pre-checks are cheap first**: format, balance, failure budget and signature are checked locally; shared QR bot checks run before any link lookup, and a shared claim whose campaign already took its claims of the hour is refused (`rate_limited`) before the human check.
- **Simulate before broadcast**: a claim that fails against the committed state never costs the keeper gas. Its link (for a shared campaign, its recipient) is held for 30 seconds, so the same failing claim cannot be simulated again and again.
- **Group commit**: one sender with one account sequence. While a transaction is in flight, new claims queue and go out together in the next one (up to 2 by default); an idle keeper sends a claim at once. When a transaction of several claims fails, its claims are sent again one per transaction. Each claim is checked again as it leaves the queue and before a transaction of its own after a failed batch (relay status, failure budget, claim end margin).
- **Relay status**: the keeper checks its keeper role and the chain gas price on a timer. Without the role, or above `COO_MAX_GAS_PRICE`, new claims are refused with `relay_paused` and queued claims wait; The balance is checked on a timer too: below `COO_MIN_BALANCE`, or (off the dev chain) unreadable for `COO_BALANCE_FAILURES` checks in a row, new claims are refused with `relay_paused`. `GET /v1/status` and the `relay` object of `GET /v1/config` report the state and its reason.
- **Failure budget**: a claim that passes simulation can still fail on chain (a race in the same block) and costs its full fee. Repeated failures pause the campaign or creator, and a breaker pauses all relaying and alerts. The sender worker counts every outcome itself, so a client that disconnects cannot hide a failure; a failed batch counts once and sends its campaigns' claims one per transaction for a while.
- **Self-claim fallback**: regular links never depend on the keeper. A recipient can sign with `keeper = recipient` and submit with their own wallet (paying the gas and getting the card refund; no claim fee is paid).
- **Keeper pay**: the realm pays the campaign's claim fee to the submitter only if it holds the keeper role and relays for another recipient; the claim of a single-use link also refunds the card's storage deposit to the signer, role or not. The keeper relays nothing while its account lacks the role, and with `COO_MIN_CLAIM_FEE` it refuses campaigns that pay less (`fee_too_low`).

### Event indexer

- Reads Coo events from RPC blocks (`COO_INDEX_SOURCE=rpc`) or from a tx-indexer (`txindexer`), and stores them with a monotonic `seq`.
- Detects chain resets by remembering the hash of a block about 64 blocks below the indexed height.
- Serves `GET /v1/campaigns/{id}/events` and an SSE stream (`/stream`, resumable with `Last-Event-ID`) that the dashboard uses for toasts, notifications and the claim chart.
- Without `COO_DATA_DIR` everything is in memory and the backfill window is re-indexed on restart. Losing the store never affects funds.

## Web

| Directory | Contents |
| --------- | -------- |
| `src/pages` | Home, create (`/new`), campaign list, public campaign page, manage page, print page, claim page (`/c/:id#k=…`). |
| `src/lib` | Link keys (`linkKeys.ts`, `masterKey.ts`), cards (`card.ts`), sealed amounts (`seal.ts`), link cache (`linkStore.ts`), transactions and simulation, keeper client, Adena mobile hand-off (`adenaMobile.ts`), CSP builder, creator session. |
| `src/wallet` | Wallet connection (Adena, and the dev wallet on the dev chain only), Adena install prompt, wallet menu, creator session hook. |
| `src/i18n` | English, Korean, Japanese, Chinese, Spanish. |

- The web app talks to the chain directly over RPC (`vm/qeval` reads, `.app/simulate` for gas) and asks the wallet to sign transactions. It talks to the keeper only for claims, its config and relay status, PoW challenges and events.
- Link secrets never leave the browser: they are derived from the creator's wallet signature, cached in the creator's `localStorage`, and travel to recipients only in the URL fragment.
- Gas for every wallet transaction (create with its GRC20 `Approve`, top-up, add links, revoke, pause, extend, gatekeeper, QR replacement, close and purge, self-claim) is simulated with the same messages and attached coins, and given a margin (+25% + 2M) within half the block gas limit. A simulation the realm refuses, or one that runs out of gas under the cap, stops the transaction before the wallet is asked. `AddLinks` batches are sized from the campaign's card length and the cap, and halved when a batch still runs out of gas in simulation. Size-aware fixed limits, set from measurements on a local gnodev ([interfaces.md](interfaces.md), "Storage layout and costs"), apply only when simulation is not possible (an account whose public key the chain does not know yet). With `VITE_MAX_GAS_PRICE`, nothing is sent while the chain's gas price is above it.
- Setting up a campaign is a list of steps shown before the wallet is asked anything (`src/lib/flowSteps.ts`, `components/FlowSteps.tsx`): create, sign the link key, register the links. A campaign of any size, shared QR included, is created in one `CreateCampaign` transaction, since nothing is stored per gift at creation. The create page runs the funding transaction and the manage page the rest; the manage page rebuilds the list from the chain to continue a setup that stopped.
- After each wallet transaction the app waits until its own RPC node has that block before reading or planning the next step, since the wallet may have sent it through another node.
- Before a claim goes through the keeper (and on the create form of a shared QR), the app reads the keeper's relay status and adds its own checks: the keeper's role on the realm (`IsKeeper`) and the chain's gas price against the keeper's limit. The stricter side wins; while the keeper is not relaying, the claim page says why and offers the self-claim ([interfaces.md](interfaces.md), "Keeper relay status").
- `CreateCampaign` carries the card size and the claim fee the creator was quoted (`ConfigJSON` `cardLen`, which sets the storage deposit and message limit, and `claimFee`, deposited for every gift); the realm refuses the campaign if either changed since, and the form reads the realm settings again.

## Deployment topology

```mermaid
flowchart LR
  U[Users] --> W[Static host<br/>web/dist + _headers/CSP]
  U --> P[HTTPS reverse proxy]
  P --> K["coo-keeper<br/>127.0.0.1"]
  K --> RPC[gno.land RPC]
  U -- "wallet txs, qeval" --> RPC
```

- **Web**: a static build (`web/dist`) served by any static host that answers unknown paths with `index.html` and sends the response headers of `_headers`. The build writes the Content-Security-Policy into `_headers`.
- **Keeper**: one process per chain and key, configured only through `COO_*` environment variables, bound to `127.0.0.1` behind a reverse proxy that serves HTTPS. Its secrets come from the environment, never from the command line or the repository.
- **Realm**: the eight packages above, then the admin and governance settings and the keeper role.

What to set after deploying the contracts, every keeper variable and every web build variable are in [operations.md](operations.md).
