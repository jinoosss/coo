# Service overview

**English** | [한국어](overview.ko.md)

Coo is a **link gift** service on gno.land. A creator deposits GNOT or a GRC20 token into the Coo realm and hands out gifts as links (or one shared QR code). Whoever opens a link receives the gift, with no wallet balance and no gas. Gifts that are never claimed go back to the creator.

This page describes what Coo offers and how it is used. For how it is built, see [architecture.md](architecture.md); for how links are protected, see [security.md](security.md); for exact formats, calls and settings, see [interfaces.md](interfaces.md).

## Who uses it

| Role | What they do |
| ---- | ------------ |
| **Creator** | Connects a wallet (Adena), creates a campaign with a deposit, generates and registers links, hands them out, and later closes the campaign for a refund. |
| **Recipient** | Opens a link on any device, enters (or fills from Adena) a `g1…` address and claims. Needs no wallet, balance or gas. |
| **Keeper** | A server that submits claims for recipients and pays their gas. The realm pays it the campaign's claim fee for each claim it submits, as long as its account holds the keeper role, and the claim of a single-use link also refunds it the storage deposit of the link's message card, which the claim deletes. It also gatekeeps shared QR campaigns and serves live events to the dashboard. |
| **Admin / governance** | Hold the access realm. Set creation permissions, service fees, the claim fee, card size, the shared QR hourly limit, the keeper list and the emergency halt. The admin is the root of trust; governance is a role of operators it appoints, who cannot move funds or the admin seat. Neither touches campaign funds. |
| **Treasury manager** | A role granted by the admin that withdraws the collected service fees from the treasury realm. |

## How a gift travels

1. **Create**: the creator picks a mode, an asset, the number of gifts, the pot and a deadline, and deposits the pot, the service fees and one claim fee per gift in one transaction (`CreateCampaign`). For a GRC20 token, `Approve` and `CreateCampaign` go in the same transaction.
2. **Generate links**: the wallet signs one message (not a transaction, free). Every link secret (and PIN) of the campaign is derived from that signature, and only each link's public key is registered on chain (`AddLinks`), together with an encrypted message card.
3. **Hand out**: the creator copies links, exports a CSV (PINs go in a separate file), or prints QR cards.
4. **Claim**: the recipient opens `https://<site>/c/<id>#k=<secret>`. The browser signs a claim with the link key and sends it to the keeper, which submits it on chain. Alternatively the recipient claims with their own wallet.
5. **Close**: the creator closes the campaign at any time. Unclaimed gifts and unpaid claim fees are refunded to the creator, and the web app deletes the campaign's link data right after (`Purge`), which returns the rest of its storage deposit to the creator.

## Features

### Campaign modes

| Mode (web) | On chain | Links | Amount per link |
| ---------- | -------- | ----- | --------------- |
| **Same gift** | `fixed` | one link per person | `pot / maxClaims`, the same for all |
| **Lucky gifts** | `sealed` | one link per person | random split of the pot (browser crypto randomness), **sealed** until claimed |
| **Gifts by amount** | `sealed` + `tiers` option | one link per person | amounts set by the creator (e.g. 10 × 1, 5 × 2, 1 × 7), sealed like lucky gifts |
| **Shared QR** | `shared` | one public QR for many people | `pot / maxClaims`; each address claims once |

- **Sealed amounts**: in lucky and tiered campaigns, only the link holder and the creator know a link's amount before it is claimed. Nobody else can tell which link holds the big gift. The amount is revealed and checked against an on-chain commitment at claim time.
- **Shared QR**: the keeper acts as the gatekeeper and stops bots with proof-of-work, per-IP limits and (off the dev chain, required) Cloudflare Turnstile. The realm accepts shared claims only from that gatekeeper, so the checks cannot be bypassed by submitting to the chain directly. The realm also takes at most `sharedClaimsPerHour` claims per shared campaign an hour (300 by default), which bounds what a compromised or dishonest gatekeeper can pay out before the creator pauses or moves the campaign.

### Assets

- GNOT (`ugnot`).
- GRC20 tokens registered in `grc20reg` (asset key `<token realm path>.<SYMBOL>`). A keeper may limit the tokens it relays; recipients of other tokens claim with their own wallet, and the web app tells them up front.

### Links and keys

- **Deterministic links**: every link of a campaign is derived from one wallet signature, so a lost browser can recover all links and PINs by signing again with the same wallet.
- **Per-campaign keys**: each new campaign gets its own random key nonce, so one signature unlocks one campaign only.
- **PIN links**: a link and its 6-digit PIN are handed out separately, so a leaked link alone cannot be claimed right away.
- **Message cards**: every link carries the creator's message, encrypted for that link's holder and padded to a fixed size, so the chain sees neither the text nor its length. The claim of a single-use link deletes its card and refunds the card's storage deposit to whoever submits the claim. A shared QR's single card stays until the creator purges the closed campaign, and revoking a link deletes its card.
- **CSV and print**: links export to CSV (PINs to a separate CSV); the print page lays out QR cards, or one poster for a shared QR.

### Campaign management

| Action | Call | Notes |
| ------ | ---- | ----- |
| Revoke a link | `RevokeLink` | The link stops working and its card deposit goes back to the creator. |
| Add gifts | `TopUp` | Raises the number of gifts and the pot (with one claim fee per added gift). |
| Extend | `Extend` | Moves the deadline; also revives an expired, unclosed campaign. |
| Pause / resume | `SetPaused` | |
| Replace a shared QR | `RevokeLink` + `AddLinks` | One transaction. |
| Change gatekeeper | `SetGatekeeper` | Shared QR only; the new gatekeeper must hold the keeper role. |
| Close | `Close` | Creator only, at any time. Refunds the unclaimed gifts and the unpaid claim fees. |
| Delete data | `Purge` | Creator only, after close. Refunds the rest of the storage deposit; the web app sends it with `Close`. |

An expired campaign is not closed automatically: its remaining gifts stay reserved for the creator in the realm until the creator closes or extends it. No keeper or admin can close a campaign.

### Dashboard

- Public campaign page with progress and a cumulative claim chart (recipient addresses are not shown).
- Creator manage page: live toasts and browser notifications for claims, link generation and recovery, CSV export, QR, revoke, pause, extend, add gifts, close.
- "Your campaigns" on the home page with pending tasks.
- UI languages: English, Korean, Japanese, Chinese and Spanish.

### Claim page

- Works on phones without a wallet: enter an address, or fill it from Adena (extension, in-app browser or the Adena mobile app).
- Shows the sealed amount (lucky gifts) and the creator's message before claiming.
- Falls back to self-claim with the recipient's own wallet when the keeper is unavailable or does not serve the campaign. The recipient then pays the gas and gets the card's storage refund, and no claim fee is paid: it stays with the campaign and goes back to the creator at close.
- A shared QR that reached its hourly limit asks the visitor to try again later, with the time it opens again.

### Administration

- **Creation**: open to anyone by default; the admin can restrict it to an allowlist (`SetOpenCreation(false)`, `AddCreator`).
- **Service fees**: a campaign fee and a fee per gift (both `0` by default), paid in ugnot at creation and top-up, sent to the Coo treasury.
- **Claim fee**: `SetClaimFee` (default 50,000 ugnot = 0.05 GNOT, 0..1,000,000) sets what new campaigns pay per claim to the keeper that submits it. The creator deposits it for every gift; each campaign keeps the fee it was created with.
- **Card size**: `SetCardLength` (default 400 chars) sets the size of new campaigns' message cards, and with it the creator's storage deposit per link and the card refund a single-use claim pays its submitter.
- **Shared QR hourly limit**: `SetSharedClaimsPerHour` (default 300, 1..10,000) caps the claims each shared campaign takes per hour.
- **Emergency halt**: `SetHalted(true)` stops claims, link registration, top-ups and creation. Close, Purge, RevokeLink, Extend, SetPaused, SetGatekeeper and Sweep keep working, so creators can always get their funds back.
- **Keepers**: the admin grants the keeper role and lists keeper URLs in the realm.

### Operations

- **Gas sponsorship**: the keeper batches concurrent claims (up to 2 per transaction by default, about 35% less gas per claim than one per transaction).
- **Relay status**: the keeper pauses relaying while its account lacks the keeper role or the chain gas price is above its cap, and reports the state on `GET /v1/status`.
- **Balance monitor**: when the keeper balance is low it refuses claims (503) and sends a webhook alert; recipients can still self-claim.
- **Failure budget**: campaigns or creators whose claims keep failing on chain are paused for a while, and a breaker pauses all relaying when many claims fail at once.
- **Event indexer and SSE**: the keeper indexes realm events (from RPC blocks or a tx-indexer) and streams them to the dashboard.

## Costs

Storage costs 100 ugnot per byte on the measured chain (gnodev), refunded to whoever deletes the data.

| Item | Cost |
| ---- | ---- |
| Register a link (default 400-char card) | ≈830 bytes of storage deposit ≈ **0.08 GNOT** (the web app's estimate: the card plus ≈430 bytes), paid by the creator; a single-use claim refunds the card's part to its submitter, and the rest comes back when the creator purges |
| Register 50 links in one tx | ≈88M gas (measured with the earlier 852-char cards) |
| Claim fee | `claimFee` per gift (default **0.05 GNOT**), deposited by the creator, paid to the keeper that submits the claim; unpaid fees are refunded at close |
| One claim (GNOT, single-use link), keeper P/L | ≈27M gas. The keeper asks for the simulated usage + 20% + 500k gas and pays for all of it, ≈40,000 ugnot with `COO_GAS_FEE=auto` at 1 ugnot per 1,000 gas. It earns the claim fee (default **50,000 ugnot**) plus the card's storage refund (≈**37,500 ugnot** for a 400-char card) |
| One shared claim, keeper P/L | No card refund, and the keeper pays the claimant entry's storage deposit: at the default fee it nets close to nothing |
| One claim (GRC20, first-time holder) | the keeper also pays ≈0.17 GNOT for the recipient's ≈2KB balance entry in the token realm, more than the default claim fee |
| Service fees | `campaignFee + maxClaims × linkFee` (ugnot), set by the admin, `0` by default |

- Claim gas was measured on a local gnodev (`-simulate only`, 400-char cards, a fixed ugnot link, a keeper holding the role): 26.0M gas in a 1-link campaign, 26.6M at 500 links, 27.0M at 2,101 links (measured while claims kept their cards), and about 27M for a single-use claim that deletes its card. The card refund was measured on gnodev with a 400-char card.
- The creator's costs are the gifts, the service fees, the claim fees of the claims a keeper submits (unpaid fees come back at close), and the storage deposit of links and cards (a single-use claim refunds its card's deposit to whoever submits it; the rest comes back when the creator purges the closed campaign, and the web app purges right after closing).
- The keeper's income is the claim fee of each claim it submits, paid only while its account holds the keeper role, plus the card refund of each single-use claim. See "Economics" in [operations.md](operations.md).
- On chains where storage refunds are withheld (ugnot is a restricted denom), neither a claim's signer nor the creator's Purge gets a deposit back; the keeper then earns only the claim fee.
- A smaller card (`SetCardLength`) lowers the creator's storage deposit per link and the card refund of a single-use claim together.

Detailed gas and storage measurements are in [interfaces.md](interfaces.md) ("Storage layout and costs", "Batching").
