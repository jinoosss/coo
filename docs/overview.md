# Service overview

**English** | [한국어](overview.ko.md)

Coo is a **link gift** service on gno.land. A creator deposits GNOT or a GRC20 token into the Coo realm and hands out gifts as links (or one shared QR code). Whoever opens a link receives the gift, with no wallet balance and no gas. Gifts that are never claimed go back to the creator.

This page describes what Coo offers and how it is used. For how it is built, see [architecture.md](architecture.md); for how links are protected, see [security.md](security.md); for exact formats, calls and settings, see [interfaces.md](interfaces.md).

## Who uses it

| Role | What they do |
| ---- | ------------ |
| **Creator** | Connects a wallet (Adena), creates a campaign with a deposit, generates and registers links, hands them out, and later closes the campaign for a refund. |
| **Recipient** | Opens a link on any device, enters (or fills from Adena) a `g1…` address and claims. Needs no wallet, balance or gas. |
| **Keeper** | A server that submits claims for recipients and pays their gas. It earns the storage refund of each claimed link's message card. It also gatekeeps shared QR campaigns and serves live events to the dashboard. |
| **Admin / governance** | Hold the access realm. Set creation permissions, service fees, card size, the keeper list and the emergency halt. The admin is the root of trust; governance is a role of operators it appoints, who cannot move funds or the admin seat. Neither touches campaign funds. |
| **Treasury manager** | A role granted by the admin that withdraws the collected service fees from the treasury realm. |

## How a gift travels

1. **Create**: the creator picks a mode, an asset, the number of gifts, the pot and a deadline, and deposits the pot in one transaction (`CreateCampaign`). For a GRC20 token, `Approve` and `CreateCampaign` go in the same transaction.
2. **Generate links**: the wallet signs one message (not a transaction, free). Every link secret (and PIN) of the campaign is derived from that signature, and only each link's public key is registered on chain (`AddLinks`), together with an encrypted message card.
3. **Hand out**: the creator copies links, exports a CSV (PINs go in a separate file), or prints QR cards.
4. **Claim**: the recipient opens `https://<site>/c/<id>#k=<secret>`. The browser signs a claim with the link key and sends it to the keeper, which submits it on chain. Alternatively the recipient claims with their own wallet.
5. **Close**: the creator closes the campaign at any time. Unclaimed gifts are refunded to the creator, and the web app deletes the campaign's link data right after (`Purge`), which returns its storage deposit to the creator.

## Features

### Campaign modes

| Mode (web) | On chain | Links | Amount per link |
| ---------- | -------- | ----- | --------------- |
| **Same gift** | `fixed` | one link per person | `pot / maxClaims`, the same for all |
| **Lucky gifts** | `sealed` | one link per person | random split of the pot (browser crypto randomness), **sealed** until claimed |
| **Gifts by amount** | `sealed` + `tiers` option | one link per person | amounts set by the creator (e.g. 10 × 1, 5 × 2, 1 × 7), sealed like lucky gifts |
| **Shared QR** | `shared` | one public QR for many people | `pot / maxClaims`; each address claims once |

- **Sealed amounts**: in lucky and tiered campaigns, only the link holder and the creator know a link's amount before it is claimed. Nobody else can tell which link holds the big gift. The amount is revealed and checked against an on-chain commitment at claim time.
- **Shared QR**: the keeper acts as the gatekeeper and stops bots with proof-of-work, per-IP limits and (off the dev chain, required) Cloudflare Turnstile. The realm accepts shared claims only from that gatekeeper, so the checks cannot be bypassed by submitting to the chain directly.

### Assets

- GNOT (`ugnot`).
- GRC20 tokens registered in `grc20reg` (asset key `<token realm path>.<SYMBOL>`). A keeper may limit the tokens it relays; recipients of other tokens claim with their own wallet, and the web app tells them up front.

### Links and keys

- **Deterministic links**: every link of a campaign is derived from one wallet signature, so a lost browser can recover all links and PINs by signing again with the same wallet.
- **Per-campaign keys**: each new campaign gets its own random key nonce, so one signature unlocks one campaign only.
- **PIN links**: a link and its 6-digit PIN are handed out separately, so a leaked link alone cannot be claimed right away.
- **Message cards**: every link carries the creator's message, encrypted for that link's holder and padded to a fixed size, so the chain sees neither the text nor its length.
- **CSV and print**: links export to CSV (PINs to a separate CSV); the print page lays out QR cards, or one poster for a shared QR.

### Campaign management

| Action | Call | Notes |
| ------ | ---- | ----- |
| Revoke a link | `RevokeLink` | The link stops working and its card deposit goes back to the creator. |
| Add gifts | `TopUp` | Raises the number of gifts and the pot. |
| Extend | `Extend` | Moves the deadline; also revives an expired, unclosed campaign. |
| Pause / resume | `SetPaused` | |
| Replace a shared QR | `RevokeLink` + `AddLinks` | One transaction. |
| Change gatekeeper | `SetGatekeeper` | Shared QR only; the new gatekeeper must hold the keeper role. |
| Close | `Close` | Creator only, at any time. Refunds the unclaimed gifts. |
| Delete data | `Purge` | Creator only, after close. Refunds the storage deposit; the web app sends it with `Close`. |

An expired campaign is not closed automatically: its remaining gifts stay reserved for the creator in the realm until the creator closes or extends it. No keeper or admin can close a campaign.

### Dashboard

- Public campaign page with progress and a cumulative claim chart (recipient addresses are not shown).
- Creator manage page: live toasts and browser notifications for claims, link generation and recovery, CSV export, QR, revoke, pause, extend, add gifts, close.
- "Your campaigns" on the home page with pending tasks.
- UI languages: English, Korean, Japanese, Chinese and Spanish.

### Claim page

- Works on phones without a wallet: enter an address, or fill it from Adena (extension, in-app browser or the Adena mobile app).
- Shows the sealed amount (lucky gifts) and the creator's message before claiming.
- Falls back to self-claim with the recipient's own wallet when the keeper is unavailable or does not serve the campaign.

### Administration

- **Creation**: open to anyone by default; the admin can restrict it to an allowlist (`SetOpenCreation(false)`, `AddCreator`).
- **Service fees**: a campaign fee and a fee per gift (both `0` by default), paid in ugnot at creation and top-up, sent to the Coo treasury.
- **Card size**: `SetCardLength` (default 852 chars) sets the size of new campaigns' message cards, and with it the storage deposit per link and the keeper's refund per claim.
- **Emergency halt**: `SetHalted(true)` stops claims, link registration, top-ups and creation. Close, Purge, RevokeLink, Extend, SetPaused, SetGatekeeper and Sweep keep working, so creators can always get their funds back.
- **Keepers**: the admin grants the keeper role and lists keeper URLs in the realm.

### Operations

- **Gas sponsorship**: the keeper batches concurrent claims (up to 8 per transaction by default) to cut gas per claim by up to about 55–59%.
- **Balance monitor**: when the keeper balance is low it refuses claims (503) and sends a webhook alert; recipients can still self-claim.
- **Failure budget**: campaigns or creators whose claims keep failing on chain are paused for a while, and a breaker pauses all relaying when many claims fail at once.
- **Event indexer and SSE**: the keeper indexes realm events (from RPC blocks or a tx-indexer) and streams them to the dashboard.

## Costs

Storage costs 100 ugnot per byte on the measured chain (gnodev), refunded to whoever deletes the data.

| Item | Cost |
| ---- | ---- |
| Register a link (default 852-char card) | ≈1,280 bytes of storage deposit ≈ **0.13 GNOT**, paid by the creator |
| Register 50 links in one tx | ≈88M gas |
| One claim (GNOT), keeper P/L | ≈16M gas; the card refund (≈0.08 GNOT) minus the fee → keeper **+0.045–0.055 GNOT** |
| One claim (GRC20, existing holder) | keeper **+0.04 GNOT** |
| One claim (GRC20, first-time holder) | keeper **−0.17 GNOT** (the recipient's ≈2KB balance entry in the token realm) |
| Service fees | `campaignFee + maxClaims × linkFee` (ugnot), set by the admin, `0` by default |

- The creator's costs are the gifts, the service fees, and the card deposits (returned for links that are revoked or never claimed when the campaign is purged).
- The keeper's only income is the card refund of each claim it relays. It does not aim to make a profit today; see "Keeper economics" in [deploy.md](deploy.md).
- On chains where storage refunds are withheld (ugnot is a restricted denom), refunds never reach the keeper or the creator.
- A smaller card (`SetCardLength`, e.g. ≈576 chars ≈ 0.1 GNOT per link) lowers the creator's cost and the keeper's margin together.

Detailed gas and storage measurements are in [interfaces.md](interfaces.md) ("Storage layout and costs", "Batching").
