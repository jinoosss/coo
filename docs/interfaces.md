# Coo interfaces

**English** | [한국어](interfaces.ko.md)

These are the agreements the contract, the keeper and the web app keep together. They describe the current implementation. When you change a value below, change all three components together.

## 1. Link format and keys

```
<web origin>/c/<campaignId>#k=<secret>
```

- `secret` is 32 bytes encoded as base64url (43 characters, no padding).
  - Browsers do not send the fragment (after `#`) to the server. So it is never stored on the web server, the keeper or the chain.
- The public key registered on chain is the public key made from an ed25519 seed, as 64 lowercase hex characters. The seed is one of:
  - Without a PIN, `secret` itself.
  - For a PIN campaign (option `pin`), `scrypt(password=PIN, salt="coo:pin:v1|" ‖ secret, N=2^15, r=8, p=1, dkLen=32)`.
  - Here `secret` is the 32 raw bytes decoded from the base64url `#k=` value, not its 43-character text; the same raw bytes key the card and seal HMACs.
- Deterministic link keys (web `src/lib/linkKeys.ts`):
  - The creator's wallet signs the message below with Adena `SignArbitrary`. Signatures follow RFC 6979, so the same key always gives the same signature.
  - v4 signs in the gno sign-data format (Adena 1.24 and later, tm2 `std.SignDataPayload`): the signed `sign/MsgSignData` holds the text itself, the origin of the requesting page as the wallet takes it from the browser, and the purpose `coo/link-keys`. v1 to v3 sign the legacy document (the text in base64, no origin or purpose), which Adena 1.24 and later refuse. When the wallet refuses it, a v2 or v3 campaign derives from the v4 message of the same campaign and nonce instead (sign-data, v4 master), so a campaign created before the change still gets links, and those links are recovered the same way. Links made with the legacy signature, and every link of a v1 campaign, are then recovered from browser storage or a CSV backup, or with a wallet that still signs the legacy document.
  - **v4 (per campaign, the default for new campaigns)**: as v3, with the option `k4=<32 hex characters>` and the one-line message below (one line because Ledger signs no line break in the sign-data format). The wallet binds the page's origin into the signed document, so a signature requested by another site derives other links.

    ```
    Coo link keys v4 for campaign #<campaignId> on <web origin> (chain <chainId>, realm <realm>, account <creator address>, nonce <k4 nonce>). Sign only on <web origin>: this signature unlocks the gift links of campaign #<campaignId>, so never sign it for another site. It is not a transaction and costs nothing.
    ```

  - **v3 (per campaign, campaigns with the `k3` option)**: when the web app creates a campaign, it puts a 128-bit random nonce in the option `k3=<32 hex characters>`. That campaign's links are derived from the signature of the v2 message below with its first line `Coo link keys v3` (and `nonce: <k3 nonce>`). A leaked signature exposes only that one campaign. The nonce is known only after the campaign exists, so a phishing site cannot collect signatures for future campaigns in advance. The cost is one signature per campaign. Unlike v2, the master does not depend on which of the two valid forms of an ECDSA signature the wallet returns (see the master below).
  - **v2 (per campaign, campaigns with the `k2` option)**: as v3, with the option `k2=<32 hex characters>` and the message below. Campaigns created with it keep deriving this way.

    ```
    Coo link keys v2
    site: <web origin>
    chain: <chainId>
    realm: <realm>
    account: <creator address>
    campaign: <campaignId>
    nonce: <k2 nonce>

    Sign only on <web origin>. This signature unlocks the gift links of campaign #<campaignId>: never sign this message for another site.
    It is not a transaction and costs nothing.
    ```

  - **v1 (whole account, older campaigns without a `k2` or `k3` option)**: one signature of the message below derives every v1 campaign link of that account. Older campaigns keep recovering this way.

    ```
    Coo link keys v1
    site: <web origin>
    chain: <chainId>
    realm: <realm>
    account: <creator address>

    Sign only on <web origin>. This signature unlocks every gift link of this account: never sign this message for another site.
    It is not a transaction and costs nothing.
    ```

  - A campaign's version is read from its options: `k4=` (v4) first, then `k3=` (v3), then `k2=` (v2), else v1. A campaign always derives with the version it was created with, so existing links are recovered the same way.
  - **Anyone who holds a v1 signature can make every v1 link and PIN of that account** (a v2 to v4 signature, only that one campaign). So the message includes the site origin and warns not to sign it on another site. A different origin derives different links. When you move to another domain, back up the links as CSV from the old origin.
  - The signature (64-byte compact secp256k1 `r ‖ s`) gives the following values, in order.
    - v1 and v2: `master = sha256(signature bytes)`, the bytes exactly as the wallet returned them.
    - v3 and v4: `master = sha256("coo:master:v<N>|" ‖ r ‖ s')` with `<N>` the version (`3` or `4`), where `s'` is `s` in its low form (`s' = n − s` when `s > n/2`, `n` the secp256k1 order). `(r, s)` and `(r, n − s)` are both valid signatures of the same message, so a wallet returning either form derives the same links.
    - `secret_i = HMAC-SHA256(master, "coo:link:v1|<campaignId>|<i>")`
    - `pin_i`: the first 8 bytes of `HMAC-SHA256(master, "coo:pin:v1|<campaignId>|<i>")` read as an integer, `mod 10^6` (6 digits, zero-padded).
  - If browser storage is lost, signing again with the same wallet derives the range `i = 0…linkCount+25`, matches it against the public keys on chain and recovers the links.
  - The master stays in memory only. Link secrets are cached in `localStorage` (`coo:links:v1:<chainId>:<realm>:<id>`) and can be exported as CSV.

## 2. Claim signature message

```
coo:claim:v1|<chainId>|<realmPath>|<campaignId>|<recipient>|<keeper>
```

- `<realmPath>` is the deployed realm path, `gno.land/r/<ns>/coo` with the namespace the code declares (`gno.land/r/nym-coogift777/coo` on `main`; `scripts/paths.sh realm`). The realm's own package path (read at init), the keeper's `COO_REALM` and the web app's `VITE_REALM` must all match.

- The link key signs these UTF-8 bytes with ed25519, and the result is sent as 128 hex characters.
- The chain, realm, campaign, recipient and fee recipient (keeper) are all bound into the signature. So someone who intercepts it cannot change where the money goes.
- The realm accepts a claim **only when the signed `keeper` is the submitter**. The submitter is the address of the realm that called the realm directly before (for a direct user call, i.e. MsgCall or MsgRun, the tx signer). The claim fee (when the submitter holds the keeper role) and the card storage refund of a single-use claim go to the submitter, so this blocks a front-run that copies a keeper tx from the mempool and submits it first to take them: both always reach the keeper the link holder chose.
- For a direct submit (self-claim), sign with `keeper = recipient`. The recipient pays the gas and gets no claim fee, with or without the keeper role; the fee stays with the campaign. The recipient does get the message card storage refund.
- Test vectors are in `contracts/scripts/vectors`.

## 3. Realm `gno.land/r/nym-coogift777/coo` (path on `main`)

### Packages

| Package                             | Kind  | Contents                                                                                                                                       |
| ----------------------------------- | ----- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `gno.land/p/nym-coogift777/access/v0`     | pure  | `access.Manager`: admin held in `gno.land/p/nt/ownable/v0` (two-step transfer `ProposeAdmin`/`AcceptAdmin`) and numbered roles (`AddRole`, `SetRoleGrantor`, `Grant`, `Revoke`, `Renounce`); each role is granted by the admin or the members of its grantor role. Errors come back as `*access.Error{Code, Detail}`. |
| `gno.land/p/nym-coogift777/coo/fault/v0`  | pure  | Error codes and `*fault.Error{Code, Detail}`. The realm panics in the form `coo: <code>: <detail>`.                                            |
| `gno.land/p/nym-coogift777/coo/linkkey/v0`| pure  | Link key cryptography: public key normalization, claim message and signature check, sealed amount commitment (`SealCommit`).                  |
| `gno.land/p/nym-coogift777/coo/campaign/v0`| pure | Domain model: `Campaign` and `Link` entities, rules (`Check*`), state transitions, `Fees`, input validation, parsing of `AddLinks` entries.     |
| `gno.land/p/nym-coogift777/coo/v0`        | pure  | Storage: campaigns and indexes, packed links, cards and recipients, per-asset reserve totals. `Store` applies state transitions and storage together. |
| `gno.land/r/nym-coogift777/coo/access`    | realm | Permission store of the Coo realm and the treasury: admin, roles `keeper` (1), `treasury_manager` (2) and `governance` (3). The two realms only read it (`IsAdmin`, `IsAuthority`, `HasRole`). See "Permissions" below. |
| `gno.land/r/nym-coogift777/coo/treasury`  | realm | Vault that receives the service fees. The access realm's `treasury_manager` role (id 2) calls `Withdraw`/`WithdrawToken`.                      |
| `gno.land/r/nym-coogift777/coo`           | realm | Public API. Handles permissions, asset movement (`Asset` interface: ugnot, GRC20), events and query JSON. Rules live in `campaign/v0`, storage in `coo/v0`. |

- The paths above are those of `main`. A chain branch declares its own namespace: `scripts/paths.sh set <ns>` rewrites every path and import. See [operations.md](operations.md).
- To release a new version, deploy to a new path (`.../v2`). Deployed packages cannot be changed.

### Campaign modes

| mode     | Links                    | Amount                                                                                                       | Submission                                                   |
| -------- | ------------------------ | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------ |
| `fixed`  | One link per person      | All the same: `pot / maxClaims`                                                                              | The signed keeper (the signature is the authority; keeper = the previous realm, or the tx signer for a user call) |
| `sealed` | One link per person      | Set per link. **Amounts are registered sealed** and revealed at claim (see "Sealed amounts" below)            | The signed keeper (same as fixed)                            |
| `shared` | One active link (QR)     | `pot / maxClaims`                                                                                            | **Only the gatekeeper** can submit. If the gatekeeper loses the keeper role, claims are blocked (the creator changes it with `SetGatekeeper`). Each address receives only once. |

- The gift asset is `ugnot` or the key of a GRC20 token registered in grc20reg (`<token realm path>.<SYMBOL>`).
- The service fee is always in ugnot and goes straight to the fee collector (the treasury address by default).
- **Message card**: the campaign's common message, sealed per link (`cardLen` characters, fixed at creation from the `SetCardLength` value, default 400; 0 for no cards, otherwise 40–4096, since 40 characters is the sealed header of an empty message). The default card is 300 bytes of encrypted card in base64url: nonce 12 + tag 16 + length 2 + 270 bytes of message.
  - The creator pays the storage deposit for the card storage at `AddLinks` (about 100ugnot per character).
  - A claim of a single-use link (fixed or sealed) deletes the card, and the VM refunds its deposit to **the signer of the claim tx**: the keeper, on top of the claim fee, or the recipient on a self-claim (measured 37,500ugnot for a 400-character card). The `Claimed` event still carries the card.
  - In shared mode, the one active link has one card that every recipient reads, so a claim does not delete it; it stays until `Purge`.
  - `RevokeLink` deletes a card, and `Purge` deletes the rest after close. Only the creator calls them, so that deposit goes back to the creator.
- **Claim fee**: ugnot per gift paid to the keeper that submits a claim (`claimFee`, fixed at creation from the `SetClaimFee` value, default 50,000 = 0.05 GNOT, 0–1,000,000).
  - The creator deposits `maxClaims × claimFee` at `CreateCampaign` and `addClaims × claimFee` at `TopUp` (see "Deposits").
  - `Claim` pays the fee to the submitter (the previous realm; the tx signer for a user call) only if it holds the keeper role in the access realm and relays for someone else (`recipient != keeper`). A self-claim (`recipient == keeper`), even from a keeper-role account, and a claim sent from an account without the role pay no fee; it stays in the campaign's `feeReserve`.
  - `Close` refunds the unpaid fees to the creator together with the unclaimed gifts (`refundedFee`). Unpaid fees are reserved: `Sweep` cannot take them, and `IsSolvent` counts them.
  - Fees go only to keeper-role accounts (granted by governance or the admin): a recipient with many links could otherwise claim them in one multi-message transaction and keep the fees above its gas.

### Transactions (crossing)

| Function | Permission | Description |
| --- | --- | --- |
| `CreateCampaign(title, asset, mode, pot, maxClaims, claimEnd, gatekeeper, options, expectedCardLen, expectedClaimFee) uint64` | Anyone (default). With `openCreation` off, only the admin, governance members and the allowlist | See "Deposits" below. `gatekeeper` is set only in shared mode and must be **an account with the keeper role** (`IsKeeper`). Other modes pass `""`. `options` are client flags (`pin` etc., `[a-z0-9,=-]`, at most 64 characters). `expectedCardLen` must equal the current card length (`ConfigJSON().cardLen`); the campaign takes that size, which sets every link's storage deposit, so a change made after the creator read it fails with `invalid_argument: card length changed: …` instead of raising the creator's costs. `expectedClaimFee` must equal the current claim fee (`ConfigJSON().claimFee`); the campaign keeps that fee for its whole life, so a fee changed after the creator read it fails with `invalid_argument: claim fee changed: …`. `title` is 1–80 bytes of UTF-8 after trimming leading and trailing spaces, and control characters (C0, DEL, C1) and bidirectional control characters (U+202A–U+202E, U+2066–U+2069) are rejected. |
| `AddLinks(id, entries) int64` | Creator | Registers 1–200 links at a time. Format: see "Link entries" below. Active links ≤ maxClaims. Revoked link keys stay in the storage bucket and count toward the registration total. A bucket holds up to 256 keys, and maxClaims sets the buckets (see "Storage layout and costs"): a campaign with maxClaims of 128 or less (one bucket) can register 256 keys in its lifetime, one with 129–2,048 gets 256 per first hex character of the public key (16 buckets), and one over 2,048 gets 256 per first two hex characters (256 buckets); a TopUp that crosses 128 or 2,048 moves the links to the new buckets at that point. A key over the limit fails with `invalid_argument` (`too many keys starting with <prefix>: …`, or `this campaign can register at most 256 link keys over its lifetime, revoked ones included`). Cards must be base64url text (see "Link entries" below). Shared mode has at most 1 active link. The creator pays the card storage deposit. |
| `RevokeLink(id, pubKey)` | Creator | Invalidates a link that has not been claimed yet and deletes its card (the deposit is refunded to the creator). Its claim fee stays in the fee reserve until `Close`. |
| `TopUp(id, addClaims, addPot) int64` | Creator | Adds gifts and pot. Fixed/shared mode requires `addPot = addClaims × amountPerClaim`. Sealed mode must keep `pot + addPot ≥ maxClaims + addClaims` (at least 1 per link), as at creation. Also takes `addClaims ×` the campaign's `claimFee` (see "Deposits"). Returns maxClaims after the increase. |
| `Extend(id, newClaimEnd)` | Creator | Moves the deadline later. Can also revive an expired campaign that has not been closed yet. Works during a halt (so campaigns do not expire while halted). |
| `SetPaused(id, paused)` | Creator | Pauses or resumes. Works during a halt. |
| `SetGatekeeper(id, addr)` | Creator | Changes the gatekeeper of a shared campaign (for a leaked key or a departing keeper). `addr` must have the keeper role. Works during a halt; does not work on a closed campaign. |
| `Claim(id, pubKey, recipient, keeper, signature, amount, salt) int64` | Signature. In shared mode, only a gatekeeper with the keeper role | Sends the gift to the recipient. A single-use link's card is deleted and its storage deposit refunded to the tx signer; a shared link keeps its card (until `Purge`). If the submitter holds the keeper role, is not the recipient and the campaign's `claimFee` is above 0, also pays it the claim fee. In shared mode, at most `sharedClaimsPerHour` claims per campaign in a one-hour window (see `SetSharedClaimsPerHour`); beyond it `rate_limited`. Returns the gift amount actually sent. `amount` and `salt` open the seal in sealed mode; other modes pass `0` and `""`. `keeper` is the submitter address bound into the signature and must equal the address of the previous realm (the tx signer for a user call) (`unauthorized`). `recipient` cannot be the coo realm address. |
| `Close(id) int64` | **Creator only** (any time, before or after expiry) | Refunds the remaining gifts and the unpaid claim fees **to the creator** and closes the campaign. Gas is constant regardless of campaign size (about 14M). Does not delete link, card or recipient data (`Purge`). Works during a halt. Returns the gift refund (the fee refund is `refundedFee` in the `CampaignClosed` event). Any other account (keepers included) gets `unauthorized`. **An expired campaign stays as it is until the creator closes it.** The remaining gifts stay deposited in the realm as the creator's share, so nothing is lost. The creator can close it at any time to get them back, or revive it with `Extend`. |
| `Purge(id, maxEntries) bool` | **Creator only**, closed campaigns only | Deletes up to `maxEntries` link keys, recipients and cards per call. A `maxEntries` of 1–100 is used as is; any other value (`0`, negative, above 100) becomes 100 without an error. Returns `true` when everything is deleted, and the campaign becomes `purged`. The released storage deposit goes to the tx signer, that is **the creator** (the web app purges right after closing). This includes the deposit for the address each shared-mode claim adds to the recipient set (about 40B, paid by the gatekeeper). Any other account (keepers included) gets `unauthorized`. A campaign that is not closed gets `invalid_argument`; an already purged one gets `inactive`. Works during a halt. |
| `AddCreator / RemoveCreator / SetOpenCreation` | admin or governance | Creation allowlist. |
| `SetFees(campaignFee, linkFee)` | admin or governance | Service fees (ugnot). Must not overflow even at `maxClaims = 10000`. |
| `SetFeeCollector(addr)` | **admin only** | Fee recipient address. Cannot be the realm itself. Governance cannot call it, because it redirects future fees. |
| `SetCardLength(n)` | admin or governance | Card length for new campaigns (0, or 40–4096; default 400). Lengths 1–39 are refused (`card length must be 0 or 40..4096`). It sets the creator's storage deposit per link and the card refund a single-use claim pays its signer. |
| `SetClaimFee(fee)` | admin or governance | Claim fee (ugnot) of new campaigns (0–1,000,000, default 50,000). Existing campaigns keep the fee they were created with. |
| `SetSharedClaimsPerHour(n)` | admin or governance | Claims one shared campaign takes per one-hour window (1–10,000, default 300). Applies to every shared campaign at once. The window is fixed, not sliding: it starts at the first claim after the previous window ended and lasts one hour, so up to twice the limit can land within an hour across two consecutive windows. It bounds what a compromised or dishonest gatekeeper can pay out before the creator pauses (`SetPaused`) or moves (`SetGatekeeper`) the campaign. |
| `SetHalted(bool)` | admin or governance | Emergency stop. Stops claims, link registration (`AddLinks`), `TopUp` and campaign creation. Close, Purge, RevokeLink, Extend, SetPaused, SetGatekeeper and Sweep keep working. |
| `Sweep(asset, to, amount) int64` | **admin only** | Sends to `to` only the part of the realm's `asset` above the reserve total (coins sent straight to the realm, tokens put in by the token issuer). `amount ≤ 0` means all of it. Cannot touch campaign gifts or unpaid claim fees. With no excess, `inactive`. Works during a halt. `Swept` event. |
| `RegisterKeeper(addr, url) / UnregisterKeeper(addr)` | admin or governance | Keeper URL list. `addr` must first hold the `keeper` role in the access realm. Registering again only changes the URL. The URL is `http(s)://`, at most 256 characters. Removing an entry from the list keeps the role (revoke the role in the access realm). |

Permissions (`gno.land/r/nym-coogift777/coo/access`):

| Function | Permission | Contents |
| --- | --- | --- |
| `ProposeAdmin(addr)` | admin only | Sets the next admin candidate. A new proposal replaces the previous one, and `""` cancels it. Proposals do not expire, so if the candidate decides not to accept, cancel it yourself with `ProposeAdmin("")`. |
| `AcceptAdmin()` | The proposed candidate only | Takes over the admin seat. The previous admin loses its authority. |
| `AddRole(label) / SetRoleLabel(id, label)` | admin only | Adds a role (granted by the admin only), renames a role. A label is 1–32 chars of `a-z`, `0-9` and `_`. |
| `GrantRole(id, addr) / RevokeRole(id, addr)` | admin, or a member of the role's grantor | Grants, revokes a role. `1` keeper (grantor: governance), `2` treasury_manager (admin only), `3` governance (admin only). All start empty. |
| `RenounceRole(id, addr)` | Role holder | Gives up its own role (`addr` is its own address). |

Queries: `PendingAdmin()`, `IsAdmin(addr)`, `IsAuthority(addr)` (admin or governance member), `HasRole(id, addr)`, `RoleLabel(id)`, `RoleGrantor(id)`, `RoleSize(id)`.

- The admin is the root of trust. Governance members are operators the admin appoints: they share the Coo settings (`IsAuthority`) and manage keepers, but cannot move the admin seat, add governance members, create roles, grant the treasury manager role or move funds (`Sweep`, `SetFeeCollector`). They step down with `RenounceRole(3, self)`. To make a governance realm the root, hand it the admin seat (`ProposeAdmin`, then `AcceptAdmin` from that realm).
- Admin functions cannot touch campaign funds.
- Address arguments (claim `recipient` and `keeper`, `gatekeeper`, the creator allowlist, the keeper list, the fee collector, `to` of `Sweep` and treasury withdrawals, admin and role addresses in the access realm) accept only lowercase bech32. Uppercase (`G1…`) is also a valid address for the same account, but the realm compares and stores addresses as strings, so it rejects them with `invalid_argument` (`… address must be lowercase`).
- Link entries (`entries`): comma-separated, each entry fixed width. `pubKey` (hex 64) [`:seal` (sealed mode, hex 48)] [`:card` (exactly `cardLen` characters, when `cardLen > 0`)]. The web app seals the message with the link secret to make the card (`web/src/lib/card.ts`).
  - A card must be base64url text (`A–Z a–z 0–9 - _`) right-padded with `.`, the form `card.ts` produces; anything else fails with `invalid_argument: a card must be base64url chars (A-Z a-z 0-9 - _) right-padded with "."`. Queries and events return cards, so only this plain text is stored.

### Deposits

- Service fee: `serviceFee = campaignFee + maxClaims × linkFee` (TopUp: `addClaims × linkFee`). Clients compute it from `ConfigJSON`.
- Claim fees: `claimFees = maxClaims × claimFee` (TopUp: `addClaims ×` the campaign's `claimFee`). At creation `claimFee` is `ConfigJSON().claimFee`, also passed as `expectedClaimFee`; a TopUp uses the campaign's own fee (`CampaignJSON`).
- ugnot gift: `send = pot + serviceFee + claimFees`
- GRC20 gift: `send = serviceFee + claimFees` (ugnot).
  - The realm takes the pot with `TransferFrom`.
  - So an earlier message in the same transaction first calls the token realm's `Approve(coo address, pot)`. The web app sends both messages in one transaction.
  - The token realm must expose `Approve(spender address, amount int64)` (foo20 style).
- TopUp follows the same rules.
- If the attached amount is not exact, a `payment` error occurs. When there is nothing to deposit, do not attach coins.

### Queries (`vm/qeval`)

Only records that the keeper and the web app read through `vm/qeval` come back as JSON. Single values come back as is. All integers inside JSON are **strings**. When the target does not exist, the query returns `""` (or `[]`).

- `ConfigJSON()`
  - realm, address, chainId, denom, halted, openCreation, campaignFee, linkFee, cardLen, claimFee, sharedClaimsPerHour, feeCollector, campaigns, maxLinksPerCall, maxLinksPerCampaign, now
- `CampaignJSON(id)`
  - Basics: id, creator, title, asset, mode, options, gatekeeper
  - Amounts: pot, amountPerClaim
  - Link and claim counts: maxClaims, linkCount, revoked, claimed, claimedAmount
  - Balance and refunds: giftReserve, refundedGift
  - Claim fees: claimFee (per gift, fixed at creation), feeReserve (fees not paid yet), refundedFee (fees Close refunded)
  - Shared claim window: windowStart (unix seconds), windowClaims (claims counted in that window)
  - Card: cardLen
  - Time: createdAt, claimEnd, closedAt
  - State: paused, closed, purged, status (`active|paused|expired|closed`)
- `CampaignsByCreatorJSON(creator, beforeId, limit≤100)`: returns the newest campaigns first. A `beforeId` of `0` starts from the newest; otherwise it starts from campaigns with a lower id. Pass the last id to get the next page.
- `LinkJSON(id, pubKey)` / `LinksJSON(id, after, limit≤100)`
  - Fields: pubKey, amount, sealed, claimed, revoked, shared, recipient, keeper, claimedAt
  - In sealed mode, `amount` is `"0"` before the claim and the amount actually paid after it. `sealed` is the seal of a sealed-mode link (48 hex characters), `""` in other modes.
  - Sorted by public key. Use `after` to get the next page.
- `HasClaimed(id, addr)`: tells whether that address has already received in shared mode.
- `LinkCard(id, pubKey)`: the sealed card of the link. `""` once a single-use link is claimed, the link is revoked or the campaign is purged (a shared link keeps its card until `Purge`).
- `IsKeeper(addr)`, `KeeperURL(addr)`: whether the address has the keeper role, and its API address.
- `KeepersJSON(after, limit≤100)`: registered keepers (by address). Fields: address, url, registeredAt, active (whether it still has the keeper role). Pass the last address as `after` to get the next page.
- `CanCreate(addr)`
- `TokenInfoJSON(asset, owner)`: for a GRC20 gift token, the registry's name, symbol, decimals, plus owner's balance and allowance for coo. `""` for `ugnot` (clients know the native coin) and unknown tokens.
- `IsSolvent()`: `true` if the realm's ugnot balance ≥ the ugnot reserve total of open campaigns (ugnot gifts plus unpaid claim fees). It does not look at GRC20. A token issuer can move its own token balance held by this realm, so judging over all assets would let any one token turn this signal `false`. See `ReservesJSON` for per-token state. The `GNOT reserves covered` line in Render is the same value.
- `ReservesJSON(after, limit≤100)`: per-asset diagnostics for assets with reserves (by asset key). Fields: asset, reserve (gift total of open campaigns; for ugnot, plus their unpaid claim fees), balance (realm balance; 0 for a token whose registration was removed), solvent. Use it to see which asset is short and by how much.

### Sealed amounts (sealed mode)

Per-link amounts in sealed mode are not visible on chain until the claim. Only a commitment and a ciphertext go on chain.

```
seal       = commit(hex 32) ‖ ciphertext(hex 16)
commit     = first 16 bytes of sha256("coo:seal:v1|<campaignId>|<pubKey>|<amount>|<salt>")
ciphertext = uint64be(amount) XOR pad
salt ‖ pad = [0:16] (salt, 32 hex characters) ‖ [16:24] (pad) of HMAC-SHA256(link secret, "coo:seal:v1|<campaignId>")
```

- The link secret is the value of `#k=` in the URL. PIN links also use the URL secret, not the PIN.
- **Whoever holds the link** can unseal the amount before the claim (the claim page shows it). **The creator** derives every link secret from a wallet signature, so the dashboard shows every amount.
- **Anyone else** cannot learn the amount before the claim. The salt comes from the link secret, so the commit cannot be brute-forced.
- At claim time, `amount` and `salt` are revealed, and the realm compares `SealCommit(id, pubKey, amount, salt)` (`gno.land/p/nym-coogift777/coo/linkkey/v0`) with the first 32 characters of the seal. If they do not match, the result is `bad_signature`.
- After the claim, the amount is public through the `Claimed` event and `LinkJSON.amount`.
- What the amount distribution reveals: the number of links, the pot total and the amounts of links already claimed. The sum of the remaining links (= the remaining pot) is also known.
- **Sealed sum**: a claim sends `min(amount, remaining pot)` and records any difference as `shortfall` in the `Claimed` event. The web app splits the pot so the sealed amounts add up exactly to the pot.
- Cross-implementation test vector: `SealCommit(1, "2e18c3a488268dc655ce7efcfcdd78ef29fd4bcadfe6f5bf741228dac2e19811", 600, "a"×32) = "a3c07631c1eb96fceffe9ebba7823af4"`

### Errors

The format is `coo: <code>: <detail>`. The codes are:

- `unauthorized`
- `invalid_argument`
- `not_found`
- `payment`
- `inactive`
- `already_claimed`
- `bad_signature`
- `halted`
- `rate_limited`: a shared campaign already took `sharedClaimsPerHour` claims in its current one-hour window (`this shared link took its N claims of the hour; try again after <unix>`)
- `invariant`

### Events

- `CampaignCreated`: campaignId, creator, asset, mode, pot, amountPerClaim, maxClaims, claimEnd, gatekeeper, cardLen, claimFee, serviceFee
- `LinksAdded`: campaignId, added, linkCount
- `LinkRevoked`: campaignId, pubKey, revoked
- `Claimed`: campaignId, pubKey, asset, recipient, keeper, amount, claimed, maxClaims, shortfall, claimFee, card
  - `shortfall`: the amount paid short because the sealed amount was larger than the remaining pot. Usually `0`.
  - `claimFee`: what the submitter was paid (`0` for a self-claim or a submitter without the keeper role).
  - `card`: the link's message card. A single-use claim deletes it from storage, so the event still carries it.
- `CampaignToppedUp`: campaignId, addClaims, addPot, maxClaims, pot, serviceFee
- `CampaignExtended`: campaignId, claimEnd
- `CampaignPaused`: campaignId, paused
- `GatekeeperChanged`: campaignId, gatekeeper, previous
- `CampaignClosed`: campaignId, closedBy, refundedGift, refundedFee, claimed
- `CampaignPurged`: campaignId, purgedBy, deleted, done
  - `done=true` means all campaign data has been deleted (`purged`).
- `Swept`: asset, to, amount, sweptBy
- `CreatorAdded`, `CreatorRemoved`: creator
- `KeeperRegistered`, `KeeperUnregistered`: keeper, url
- `ConfigChanged`: the current settings: halted, openCreation, campaignFee, linkFee, cardLen, claimFee, sharedClaimsPerHour, feeCollector

### Storage layout and costs (measured on gnodev, 100ugnot/byte)

- **Link bucket**
  - One node stores the following values, packed at fixed width in key order.
    - Sorted public keys
    - State flag (`0` open, `1` claimed, `r` revoked)
    - Sealed mode: the seal (48 hex) and the paid amount (16 hex, 0 before the claim)
    - A 90-character claim record slot (recipient 40 + keeper 40 + time 10)
  - **Claim record slots are pre-created as blanks when links are registered.** So the creator pays the storage cost, and a claim only overwrites the slot.
    - The deposit the keeper pays is close to 0 (about 24 bytes for a fixed claim), far less than the card the same claim deletes.
    - When the creator deletes data, the only deposit it gets back is the deposit it paid itself. So the creator never takes deposit the keeper paid.
  - A claim rewrites its whole bucket, so its gas grows with the bucket: about 7.6k gas per key on a local gnodev (22.6M for a 1-link campaign, 26.4M at 500 links when all of them shared one bucket; measured before the claim fee). So campaigns spread their links over more buckets as they grow, keeping a bucket at about 128 keys or fewer for random keys:
    - `maxClaims ≤ 128`: one bucket.
    - `129–2,048`: 16 buckets by the first hex character of the public key.
    - `> 2,048`: 256 buckets by the first two hex characters.
    - The campaign's `ShardDepth` (how many leading hex characters pick the bucket: 0, 1 or 2) fixes this decision. It only grows.
    - A TopUp that crosses 128 or 2,048 moves the existing links to the new buckets (crossing 128 also moves the shared-mode recipients).
    - A claim now stays at about 26–27M gas whatever the campaign size: 26.0M in a 1-link campaign, 26.6M at 500 links, 27.0M at 2,101 links (`-simulate only` on a local gnodev, 400-character cards, a fixed ugnot link, submitted by a keeper that holds the role, so the claim fee is paid; measured while claims kept their cards). A single-use claim that deletes its card uses about 27M.
  - A bucket holds at most 256 entries, revoked keys included. This stops the creator from picking keys to pile them into one bucket.
- **Shared-mode recipient set**
  - A sorted string of addresses. A campaign with more than 128 gifts splits it into 32 by the last character of the address (one set per bech32 character).
  - The nodes (about 2KB each) are pre-created in the creator's tx when the campaign is created. A claim only adds the 40-byte address (about 4,000 ugnot of storage deposit, paid by the gatekeeper).
- **Message cards**: stored 16 per node. A single-use claim deletes its card; a shared link's card stays until `Purge`. `RevokeLink` and `Purge` delete the rest. A shared campaign stores no per-gift data (no claim slots), whatever its size.
- Coins attached to a call with no deposit (Claim, AddLinks, Close, etc.) are rejected by the chain: a call that never reads its attached coins fails ("coins were sent but the called function never read them").
- Deposits are taken only in a direct MsgCall: coins attached to a transaction go to the realm it calls first, so a deposit through another realm or `MsgRun` is refused with `payment`.
- Service fees go straight to the fee collector at creation (and TopUp), so Close does not return them.
- A GRC20 Close does not fail when the realm's token balance is below the reserve (for example, when the token issuer moved the realm's balance). It refunds only what the realm actually holds.
  - Campaigns of the same token share one realm balance. So when the balance is short, the campaign that closes first is refunded from the remaining balance (first come, first served). Campaigns that close later receive less or nothing.
  - Close removes that campaign's whole reserve from the ledger. If the realm balance is restored later, that share does not go to the creator. It becomes excess above the reserve total and can be swept with `Sweep`.

| Operation                                               | storage deposit                         | gas                 |
| ------------------------------------------------------- | --------------------------------------- | ------------------- |
| Register 200 links (fixed)                              | 31–34KB / about 3.1–3.4 GNOT            | 430–457M            |
| 1 claim in a 1 / 500 / 2,101-link campaign (ugnot, fixed) | the card is freed: its refund (≈37,500 ugnot for a 400-character card) goes to the signer | about 26.0M / 26.6M / 27.0M with kept cards; about 27M with the card deleted |
| 1 sealed claim (ugnot)                         | 0–24B                                   | about 16.3M         |
| 8 sealed claims in one tx (keeper batching)    | 0–24B each                              | 58.4M, 7.3M per claim |
| 1 shared claim                                          | about 40B (≈4,000 ugnot) for the claimant address | about 27M (as of gno 4c8ca191a) |
| 1 GRC20 claim, address receiving the token for the first time | about 2KB in the token realm (0.2 GNOT) + 24B in coo | about 20.4M |
| Close (independent of campaign size)                    | 0. But in a GRC20 campaign, if the creator's token balance slot is missing (for example, it was deleted when the balance reached 0), the refund transfer creates that slot again (about 2KB, 0.2 GNOT), and the creator who closes pays for it | about 14M |
| Delete data (1 Purge, 2000-link campaign)               | Refunded to the creator (the Purge signer) (up to about 48 GNOT for 25 entries) | about 24M for 10, about 37M for 25, about 59M for 50, about 101M for 100 |

- The fixed claim row was measured after the claim fee, with 400-character cards (the per-size gas while claims kept their cards). The other rows were measured earlier (before the current bucket layout, the card check or the claim fee, depending on the row), so their gas is not directly comparable; registering links now also pays the card check (see AddLinks below).

- The VM refunds a deposit to the caller of the tx that deleted the storage. So the claim of a single-use link gives the card refund to its signer: the keeper, on top of the claim fee, or the recipient on a self-claim. Only the creator can `RevokeLink` and `Purge`, so the creator receives the deposit back for the remaining cards, link keys and recipients. In shared mode, the gatekeeper pays the deposit for the address a claim adds to the recipient set (about 40B per claim), but that refund also goes to the creator who purges.
- However, on chains where ugnot is a restricted denom (transfers locked), the VM withholds this refund instead of giving it to the signer (`StorageUnlockEvent.refund_withheld`). On such chains a claim's signer gets no card refund and the creator's Purge does not get the deposit back; the keeper then earns only the claim fee.
- Link registration cost (measured on gnodev with the earlier 852-character card): 3 links 0.86 GNOT, 10 links 1.69 GNOT.
- Keeper P/L per claim: the keeper asks for gasWanted = the simulated usage + 20% + 500k and the chain charges the fee for all of gasWanted, used or not (`COO_GAS_FEE=auto`: gasWanted × gas price × 1.2). A ugnot claim of a single-use link uses about 27M gas, so it costs about 40,000 ugnot at 1 ugnot per 1,000 gas, and earns the claim fee (50,000 ugnot by default) plus the card refund (about 37,500 ugnot for a 400-character card). A shared claim earns no card refund and pays the deposit of the claimant entry, so it nets close to nothing at the default fee. A claim by an address receiving the GRC20 token for the first time also costs the keeper about 0.17 GNOT of storage deposit in the token realm.
- The keeper's income is the claim fee of the claims it submits, paid only while its account holds the keeper role, and the card refund of single-use claims. The keeper does not close or purge campaigns.
- The keeper does not weigh profit or loss per claim; it refuses only campaigns whose claim fee is below `COO_MIN_CLAIM_FEE`. If GRC20 losses grow, the operator can limit the tokens it relays with `COO_ASSET_ALLOWLIST`.
- Creator transactions, measured with `.app/simulate` on a local gnodev (built from gno 71169cb6e, 852-character cards, before the claim fee); gas also moves with the realm's state and the gno version:

| Creator transaction                                   | gas                                            |
| ----------------------------------------------------- | ---------------------------------------------- |
| CreateCampaign fixed or sealed (any size)             | 15.4M                                          |
| GRC20 Approve + CreateCampaign                        | 23.4M                                          |
| TopUp fixed 400 → 500 / 400 → 600, 400 links          | 13.2M / 32.0M (the second re-sharded the links at the earlier 500 threshold) |
| AddLinks 100 links                                    | about 310–370M (with the card check; 160M before it) |
| RevokeLink / SetPaused / Extend / SetGatekeeper       | 19.0M / 10.3M / 10.7M / 13.0M                  |

- The TopUp row was measured with the earlier layout (16 link buckets and 8 recipient sets above 500 gifts) and have not been re-measured. Now a TopUp re-shards when it crosses 128 or 2,048 gifts, and a shared campaign over 128 gifts pre-creates 32 recipient sets.
- Shared CreateCampaign and TopUp no longer write a claim slot per gift, so the earlier shared measurements (about 75K gas per gift) no longer apply; they have not been re-measured.
- AddLinks checks every card character with a table lookup, about 4.5k gas per character. Before the check, AddLinks of 1 and 200 links took 16.6M and 307M.

- The storage deposit is settled per message: a message without `max_deposit` may lock at most the chain's vm `default_deposit` (100 GNOT on gno.land, 1MB at a `storage_price` of 100ugnot/byte). Shared campaigns no longer store a card-sized claim slot per gift: CreateCampaign stores the campaign and its recipient sets, not per-gift data. So a shared QR campaign of any size is created with one `CreateCampaign` message, and a QR top-up is one `TopUp`.

## 4. Keeper HTTP API (default `:8095`)

| Method and path                                           | Description                                                                                                                                                                                                                           |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /healthz`                                            | Always **200** while the process accepts requests (liveness). The body `{status: ok\|low_balance\|balance_unknown, keeper, balance, minBalance, checkedAt, balanceError?, indexedHeight}` carries the balance state. Use this for health checks after a release and for restart policies. |
| `GET /readyz`                                             | Same body as `/healthz`. **503** when the balance is below `COO_MIN_BALANCE` (`status: low_balance`), or, off the dev chain, when it could not be read for `COO_BALANCE_FAILURES` checks in a row (`status: balance_unknown`) (whether it can accept claims). Load balancers use it to decide whether to send claim traffic. |
| `GET /v1/config`                                          | Returns `{chainId, realm, keeper, minClaimFee, assets?, shared:{enabled, powBits, captchaSiteKey?}, features:{events}, relay}`. `minClaimFee` is `COO_MIN_CLAIM_FEE` (ugnot, as a string; `"0"` accepts any claim fee): this keeper relays a campaign only when its `claimFee` is at least that. `assets` is present only when `COO_ASSET_ALLOWLIST` is on, and lists the assets this keeper relays (absent means all assets). A shared campaign's gatekeeper must be this `keeper` address, and that address must be registered as a keeper in the realm. `relay` is the relay status object of `GET /v1/status`. |
| `GET /v1/status`                                          | Returns the relay status object alone (see "Relay status" below): whether this keeper relays claims right now, and why not. It reads only in-memory state, is sent with `Cache-Control: public, max-age=5` and the same CORS headers as the other endpoints. |
| `GET /v1/challenge?campaignId=N`                          | `{challenge, bits, expiresAt}`. The PoW puzzle for shared claims.                                                                                                                                                                     |
| `POST /v1/claims`                                         | The body is `{campaignId, pubKey, recipient, signature, amount?, salt?, challenge?, nonce?, captcha?}` (sealed mode requires `amount` and `salt`; numbers are also accepted as strings), and the response is `{txHash, height, asset, amount, recipient}` (all numbers are strings). |
| `GET /v1/campaigns/{id}/events?after=<seq>&limit=<n≤100>` | Returns indexed realm events as `{events:[{seq,height,time,txHash,type,campaignId,attrs}], height}`.                                                                                                                                  |
| `GET /v1/campaigns/{id}/stream?after=<seq>`               | Streams events as Server-Sent Events. Each message has `id: seq`, and its data is the event JSON above. Resume with `Last-Event-ID`. Concurrent connections are limited to `COO_MAX_STREAMS` (2000) in total and `COO_MAX_STREAMS_PER_IP` (4) per client IP. Each write to a stream has a 30-second limit: a client that stops reading loses its stream (and its slot). The keeper closes streams right away when it shuts down, and clients reconnect with `Last-Event-ID`. |

### Claim processing order

1. Validates the format, down to the bech32 checksum of the recipient address. If the recipient is the keeper itself or the coo realm address (derived from the realm path the same way gno does), the keeper rejects it with `invalid_argument`, because the realm does not send gifts to itself.
2. Checks that the keeper relays claims right now: its account holds the keeper role, the chain gas price is within `COO_MAX_GAS_PRICE`, its balance is known and above `COO_MIN_BALANCE` and the failure breaker is closed. If not, the keeper rejects with `relay_paused` (503) and the reason (see "Relay status" and "On-chain failure budget" below).
3. Verifies the signature locally (keeper is its own address).
4. If there is a challenge, checks the MAC, the expiry, whether the challenge was already used, and the PoW (no chain queries).
5. Reads the campaign with qeval and checks:
   - that the campaign is `active`
   - that the asset is in `COO_ASSET_ALLOWLIST` (only when it is on). If not, the keeper rejects with `asset_not_served` (422), and the user claims with their own wallet. The web app reads `assets` from `/v1/config` and points to the direct claim from the start.
   - that the campaign's `claimFee` is at least `COO_MIN_CLAIM_FEE`. If it is lower, the claim fee does not cover what this keeper needs, so it rejects with `fee_too_low` (`this campaign pays N ugnot per claim, below the M ugnot this keeper needs to repay its gas; claim with your own wallet instead`), and the user can claim with their own wallet.
   - whether claims for the campaign or its creator have failed on chain too often and are briefly blocked. If so, the keeper rejects with `relay_paused` (503) and the reason `paused` (see "On-chain failure budget" below).
   - that the campaign's claim period (`claimEnd`) does not end within `COO_CLAIM_END_MARGIN` (30 seconds by default). A claim sent that late could pass simulation and still reach a block after the end, so the keeper rejects it with `inactive` (409).
6. For a shared campaign, runs the bot checks **before** looking up the link and the recipient, because the secret of a shared QR is public and anyone can make a signature.
   - that this keeper is the gatekeeper
   - that there is quantity left
   - that there is a challenge (otherwise `challenge_failed`)
   - that the campaign's hourly window is not full: when it already holds `sharedClaimsPerHour` claims (`windowClaims` of `CampaignJSON` against `ConfigJSON`), the keeper rejects with `rate_limited` (429) and the time the window ends, before the challenge is used up, the Turnstile check and the per-IP slot. The realm configuration is cached like campaign reads; the simulation applies the current limit.
   - that the challenge was not used yet: the keeper uses it up here, before the Turnstile check, so one solved challenge buys one Turnstile check at most and a refused claim needs a new challenge
   - that the Turnstile token is valid (when it is on)
7. Checks that the link exists and is not revoked.
8. Checks by mode:
   - fixed/sealed: that the link has not been claimed yet
   - sealed: that `amount` and `salt` open the seal. Otherwise `bad_signature`. Other modes ignore both values.
   - shared: after checking that `HasClaimed` is false, uses one unit of the per-IP quota (the challenge was already used up in step 6).
9. Rejects concurrent requests for the same link (for shared, the same recipient).
10. **Simulates.**
    - The limit is 40M gas (ugnot gift, `COO_GAS_WANTED`) or 50M (GRC20 gift, `COO_GAS_WANTED_GRC20`).
    - When `COO_MAX_DEPOSIT` is set, each message carries it as its storage deposit cap; when it is unset, the messages carry no cap and the chain's default deposit limit applies. (An address receiving a GRC20 token for the first time uses about 0.2 GNOT in the token realm. The keeper pays that deposit, and the recipient gets it back by emptying the balance.)
    - If the simulation fails, the keeper does not broadcast. So the keeper spends no gas on a claim that would fail **against the currently committed state**. A claim rejected in simulation for a reason of its own (a realm error, a deposit or gas need above this keeper's caps) holds its link (for a shared campaign, the recipient) for 30 seconds: a retry in that time gets the same error, with the seconds left, without another simulation. A failed simulation request, or a refusal of the keeper's own transaction (its funds, fee or sequence), holds nothing.
    - The simulation cannot see the mempool. So a claim that passed simulation can still fail on chain (another tx in the same block claimed the link first, the creator paused the campaign, etc.). A tx that fails on chain still pays the full fee. To keep such failures from repeating, the keeper holds failed claims for a while (see batching below).
11. Broadcasts. `gasWanted` is the simulated gas + 20% + 0.5M, and does not exceed the limit.
    - The per-IP count in shared mode is rolled back only when the claim has definitely failed. It is not rolled back when the result is unknown, such as on a timeout.

### Batching (group commit)

A claim tx has a fixed cost unrelated to its messages (signature check, account handling, etc., about 11M gas). So the keeper batches concurrent claims into one tx as several `Claim` messages.

- There is one sender worker, and it sends one tx at a time (because there is one account sequence).
- Claims that arrive while a tx is out queue up and go out together in the next tx, up to `COO_BATCH_MAX` (2 by default). A claim that arrives while the keeper is idle goes out alone right away, without waiting. So latency does not grow.
- As each claim leaves the queue, the keeper checks again what it checked on arrival without reading the chain: the relay status (keeper role, gas price, balance, failure breaker), the failure budget of the claim's campaign and creator, and the claim end margin. A claim that no longer passes is answered with that error and not sent.
- While the keeper role is missing or the gas price is above `COO_MAX_GAS_PRICE`, queued claims are held: they are neither sent nor answered. They go out once the condition clears; a request whose `COO_CLAIM_TIMEOUT` runs out first gets `relay_paused` with the reason, and its claim is not sent.
- Each message gets its own simulation limit, and the storage deposit cap `COO_MAX_DEPOSIT` when it is set. The limit of the whole batch is their sum.
- If a tx of several claims fails (in simulation or on chain), the tx does not tell which claim failed it, so the keeper sends each of its claims in a tx of its own. Each claim then meets its own outcome. Before each of those txs the keeper runs the queue checks again (relay status, failure budget, claim end margin): the failed batch may have opened the breaker or used up a campaign's failure budget, and a claim that no longer passes is answered with that error and not sent. After a batch that failed on chain, such a claim is still simulated alone and held, like an abandoned one (below).
- **A batch that failed on chain** counts once against the failure breaker (its fee was paid), and every campaign in it is sent one claim per tx for 10 minutes. Of its claims, sent alone afterwards, one that fails in simulation is blamed for the batch (counted against its campaign and creator), and one that fails on chain pays for its own tx.
- Claims whose requests were abandoned before their own tx (the connection dropped or timed out) are not sent. After a batch failed on chain they are still simulated alone: one that fails is counted and held like any other, and the others are held for 1 minute before they are dropped. A claim whose recheck cannot reach the chain is held for 1 minute as well. Leaving does not make a claim from a failed batch free to try again.
- **Claims that failed on chain** (a DeliverTx failure, or a claim that still fails when simulated alone right after its batch failed on chain) are held.
  - That link (for a shared campaign, the recipient, because all recipients of a shared campaign share one link) is rejected with `rate_limited` (429) for 1 minute.
  - Claims for that campaign are sent one per tx, unbatched, for 10 minutes. So one link cannot keep reverting the batches of other claims.
- **Claims with an unknown result** (sent, but no result within 60 seconds) also get that link (for shared, the recipient) rejected with `claim_in_progress` (409) for 1 minute. That tx may still be in the mempool, so a claim sent again in the meantime would pass simulation, and one of the two would fail on chain. Claims for the same link already in the queue also get the same error without simulation.
- The amount paid for each request is found in the tx's `Claimed` event by `pubKey|recipient`. Requests batched into the same tx get the same `txHash`.
- Even if a request is canceled or times out, a tx already sent is processed to the end. Only requests that have not left the queue yet are dropped.
- Txs are sent with `broadcast_tx_sync` (it waits only for CheckTx). Then the keeper queries the `tx` result by hash every 0.5 seconds to confirm the commit. Each tx has a 60-second limit from simulation to result. These 60 seconds start when the claim leaves the queue and is put in a tx. Time waiting in the queue counts only against the limit of the whole request (`COO_CLAIM_TIMEOUT`, default 90 seconds). If there is no result within the limit, the response is "result unknown" (`chain_error` or `unavailable`). The tx can still land on chain later, so the web app checks the chain again for the claim.
- The keeper reads the account sequence from the chain only once and counts it itself after that. A tx with an unknown result also counts as having taken a sequence, so the next tx does not collide on the same sequence. If CheckTx rejects with a signature error (unauthorized) because a tx dropped out of the mempool or another process uses the same key, the keeper reads the account again, re-signs and resends once.

| Claims per tx | Total gas  | Gas per claim | vs. single |
| ------------- | ---------- | ------------- | ---------- |
| 1             | 16.3–16.7M | 16.3–16.7M    | –          |
| 2             | 21.8M      | 10.9M         | −35%       |
| 4             | 32.8M      | 8.2M          | −51%       |
| 8             | 54.7–58.4M | 6.8–7.3M      | −55~59%    |

(Measured on gnodev, before the current bucket layout and the claim fee: the rows show what batching saves, not current totals. A lone fixed claim now measures about 27M, see "Storage layout and costs". The larger values in the 8 row are sealed claims, which cost about 0.5M more per claim for the seal check.)

### On-chain failure budget

A claim that passed simulation can still fail on chain, and the keeper pays the full fee. Someone can also cause this on purpose: a link holder can claim the same link first with their own wallet, or the creator can pause the campaign or revoke the link in between. So the keeper counts claims that failed on chain ("Claims that failed on chain" above).

- The sender worker counts each outcome itself, whether or not the request is still connected. A client that drops the connection after its claim went out does not keep a failure off the counts.
- If claims for one campaign fail `COO_FAIL_PER_CAMPAIGN` (3) times within `COO_FAIL_WINDOW` (1 hour), the keeper rejects claims for that campaign with `relay_paused` (503) for `COO_FAIL_COOLDOWN` (1 hour).
- If one creator's campaigns fail `COO_FAIL_PER_CREATOR` (5) times in total, the keeper rejects all of that creator's campaigns for the same time. This stops failures spread across campaigns.
- Failure breaker: if `COO_BREAKER_FAILURES` (10) or more txs fail on chain within `COO_BREAKER_WINDOW` (10 minutes), and they are at least `COO_BREAKER_RATIO` (0.25) of the claims included in blocks in that time, the keeper rejects all claims with `relay_paused` for `COO_BREAKER_PAUSE` (5 minutes) and alerts `COO_ALERT_WEBHOOK_URL`. Each failed tx counts once: a lone claim's tx, or a batch whoever is to blame. A claim blamed for a failed batch counts against its campaign and creator only, so the batch's fee is not counted twice. Because of the ratio condition, rare race failures during heavy traffic do not open it.
- Claims rejected in simulation cost no fee, so they are not counted. Claims with an unknown result are not counted either.
- The rejection (`relay_paused`, reason `paused`) happens before the link lookup and the Turnstile check, and again when a queued claim leaves the queue. Setting a number to `0` turns that check off.
- The counts live only in the keeper process memory and start over on restart.

### Relay status

`GET /v1/status` returns the relay status object, and `GET /v1/config` carries the same object as `relay`:

```json
{
  "ready": false,
  "reason": "gas_price_high",
  "keeperRole": true,
  "roleCheckedAt": "1800000000",
  "gasPrice": "5.5",
  "maxGasPrice": "5",
  "gasCheckedAt": "1800000010"
}
```

| Field | Meaning |
| ----- | ------- |
| `ready` | `true` when the keeper relays claims right now. |
| `reason` | `""` when ready; otherwise the first that applies of `no_keeper_role`, `gas_price_high`, `low_balance`, `balance_unknown` (the balance could not be read for `COO_BALANCE_FAILURES` checks in a row) and `paused` (the failure breaker is open). A claim sent now gets `relay_paused` with this reason. |
| `keeperRole` | Whether the last role check found the keeper role on the keeper's account (`false` before the first answer). |
| `roleCheckedAt` | Unix seconds of the last answered role check, as a string (`"0"`: none yet). |
| `gasPrice` | The last chain gas price read, in ugnot per 1000 gas, as a decimal string (`"0"`: none yet). |
| `maxGasPrice` | `COO_MAX_GAS_PRICE` as a decimal string; `"0"` when there is no cap (also with a fixed `COO_GAS_FEE`). |
| `gasCheckedAt` | Unix seconds of the last gas price read, as a string (`"0"`: none yet). |

- **Keeper role**: the keeper asks the realm `IsKeeper(<keeper address>)` at startup and every `COO_ROLE_INTERVAL` (60 seconds). Without the role the realm pays it no claim fee and refuses it as a gatekeeper, so the keeper relays no claims until the role is granted again: new claims get `relay_paused` (reason `no_keeper_role`) and queued claims are held. Losing and regaining the role are logged and sent to `COO_ALERT_WEBHOOK_URL`.
- **Gas price**: the keeper reads the chain gas price at startup and every `COO_GAS_PRICE_INTERVAL` (10 seconds). While it is above `COO_MAX_GAS_PRICE` (5 ugnot per 1000 gas by default), new claims get `relay_paused` (reason `gas_price_high`) and queued claims are held until it is back at or under the cap. Each transaction is still priced with the cap applied, as described for `COO_GAS_FEE=auto`.
- **Balance**: below `COO_MIN_BALANCE` new claims get `relay_paused` (reason `low_balance`); queued claims are answered the same way when they leave the queue. The keeper reads its balance every `COO_BALANCE_INTERVAL` and counts only the native `ugnot` coin (coins issued by realms are other denoms, whatever their name). When `COO_BALANCE_FAILURES` checks in a row fail (3 by default), the balance is unreadable: off the dev chain new and queued claims get `relay_paused` (reason `balance_unknown`) until a check succeeds, and `COO_ALERT_WEBHOOK_URL` is alerted; on the dev chain the keeper only warns.
- A role or gas price check that cannot reach the chain keeps the last answer; before the first answer nothing is held. A failed balance check keeps the last answer until `COO_BALANCE_FAILURES` of them fail in a row.

### Shared QR bot defense

- **challenge**: in the form `<campaignId>.<expiry>.<bits>.<random>.<mac>`.
  - The mac is the first 16 bytes of `HMAC-SHA256(COO_CHALLENGE_SECRET, "coo:challenge:v1|"+body)`. With `COO_CHALLENGE_BIND_IP=true`, it is computed over `"coo:challenge:v2|"+<client IP key>+"|"+body`, so the challenge works only from the network that received it (off by default; switching between Wi-Fi and mobile data while solving requires fetching a new one).
  - The server stores no state. A challenge expires after 5 minutes and can be used once.
  - The keeper checks the MAC, expiry, use and PoW before querying the chain. Requests with a forged challenge or a reused one are rejected without using RPC or Turnstile.
  - Shared claims without a challenge and claims that fail Turnstile are rejected after one campaign query. Link and recipient lookups (`LinkJSON`, `HasClaimed`) happen only after these checks pass.
  - A challenge is used up right before the Turnstile check, whatever happens to the claim next: one solved challenge buys one Turnstile check at most, and a client sends each try with a new challenge. The per-IP count is taken only later (after `HasClaimed`) and rolled back only when the claim definitely failed.
- **PoW**: find a nonce such that the first `bits` bits of `sha256("coo:pow:v1|<challenge>|<recipient>|<nonce>")` are 0.
  - The default is 18 bits, under 1 second in a browser.
  - It is bound to the recipient address, so a solution cannot be reused for another address.
- **Per-IP limit**: counts successful claims per IP per campaign. The default is 3 per 24 hours.
- **Turnstile**: on when `COO_TURNSTILE_SECRET` and `COO_TURNSTILE_SITEKEY` are set. **Required** with `COO_SHARED=true` on a non-dev chain; without it, the keeper does not start. Turn it off with `COO_SHARED_ALLOW_NO_CAPTCHA=true` only for testing, accepting the risk.
  - The token's `action` must be `coo-claim` (the value the web widget sets), and its `hostname` must be one of `COO_TURNSTILE_HOSTNAMES`, compared case-insensitively (default: the hosts of `COO_CORS_ORIGINS`). `COO_TURNSTILE_HOSTNAMES=*`, or `COO_CORS_ORIGINS=*` with it unset, turns the hostname check off; only the dev chain allows that.
  - The token must be bound to the claim's challenge with Turnstile `cData`: the web app renders the widget with `cData` = the lowercase hex SHA-256 of the exact `challenge` string (from `GET /v1/challenge`, sent back as `challenge` in `POST /v1/claims`), 64 characters. The keeper requires the `cdata` that siteverify returns to equal `hex(sha256(challenge))`. A token without it, or solved for another challenge, is refused with `challenge_failed`, like any failed Turnstile check.
- **Request format**: `POST /v1/claims` accepts only `Content-Type: application/json` (415). This blocks `text/plain` and form requests that browsers send without a preflight.
- The realm accepts only claims submitted by the gatekeeper. So nobody can bypass these checks by submitting directly to the chain.

### Errors

The error body is `{"error":{"code","message","reason?"}}`. `reason` is present only with `relay_paused`: `no_keeper_role`, `gas_price_high`, `low_balance`, `balance_unknown` or `paused`.

| HTTP | code                                               |
| ---- | -------------------------------------------------- |
| 400  | `invalid_argument`                                 |
| 401  | `bad_signature`                                    |
| 403  | `unauthorized`, `challenge_failed`                 |
| 404  | `not_found`                                        |
| 409  | `already_claimed`, `claim_in_progress`, `inactive` |
| 422  | `fee_too_low`, `asset_not_served`                  |
| 429  | `rate_limited`                                     |
| 502  | `chain_error`                                      |
| 503  | `unavailable`, `halted`, `relay_paused`            |

`rate_limited` (429) is used for the per-IP request limit, the per-IP claim limit of shared campaigns, the 1-minute wait for links and recipients that failed on chain, and a shared campaign that already took its claims of the hour (the realm's `sharedClaimsPerHour`; also when the realm refuses a claim with `rate_limited`). `claim_in_progress` (409) is used when a claim for the same link is in progress, or when the result of the previous claim is not known yet (1 minute). `relay_paused` (503) is used while the keeper relays no claims (reasons `no_keeper_role`, `gas_price_high`, `low_balance`, `balance_unknown`, and `paused` while the failure breaker is open), and for claims of campaigns and creators caught by the on-chain failure budget (reason `paused`). The error message tells the user to claim with their own wallet (for shared campaigns, to try again later). `inactive` (409) is also used for a campaign whose claim period ends within `COO_CLAIM_END_MARGIN`.

### Environment variables

The keeper reads only `COO_*` environment variables. Each one, with its default and the recommended production setting, is listed in [operations.md](operations.md) ("Keeper settings").

### Shutdown (SIGTERM/SIGINT)

- The keeper stops accepting new connections and closes SSE streams right away (the web app reconnects with `Last-Event-ID`).
- It waits for in-flight claims for up to `COO_CLAIM_TIMEOUT`+1 second (at most 30 seconds). Requests still left after that are disconnected. Txs already sent may land on chain, and the web app checks the chain again for the claim. The exit code is 0 even when it ends this way.

## 5. Web

| Path                     | Screen                                                                                     |
| ------------------------ | ------------------------------------------------------------------------------------------ |
| `/`                      | Introduction, active campaigns, my campaigns and to-do list                                |
| `/new`                   | Create a campaign: mode (fixed, lucky, by amount, shared QR), GNOT or GRC20, PIN, message, duration |
| `/campaigns`             | List of all campaigns (newest first, paged)                                                |
| `/campaigns/:id`         | Public page: progress and claim chart. Recipient addresses are not shown. A link to the manage page for the creator |
| `/campaigns/:id/manage`  | Creator manage page (`?tab=settings`, `overview`, `links`). Requires creator sign-in       |
| `/campaigns/:id/print`   | Print QR cards. Shared mode prints one poster. Requires the same creator sign-in as the manage page |
| `/c/:id#k=…`             | The recipient's claim page                                                                 |

`:id` is the campaign id in plain decimal (`1`, `42`): no sign, spaces, leading zeros or other bases. Any other spelling (`0x1`, `+1`, `01`) shows the not-found page.

Wallet transactions:

- Every wallet transaction is sized by `.app/simulate` with the same messages and attached coins (+25% + 2M, at most half the block gas limit). A transaction the realm refuses in simulation is never sent. Size-aware fixed limits apply only when the account's public key is unknown (`web/src/lib/coo.ts`, set about 1.5× above the measurements in "Storage layout and costs").
- A simulation that runs out of gas under that cap is not replaced by a fixed limit: the transaction is not sent, and the page says it needs more gas than one transaction may use.
- `AddLinks` transactions carry as many links as the estimate for the campaign's card length fits under the cap with the margin above, at most 100 (fewer for long cards: about 78 at 4,096 characters with a 1.5B cap). A transaction that still runs out of gas in simulation is split in halves until it fits; a single link that does not fit stops the registration.
- With `VITE_MAX_GAS_PRICE`, no wallet transaction is sent while the chain's gas price (`auth/gasprice`) is above it; the user is told to try again later.

Creating a campaign (step by step):

- Before anything is asked of the wallet, the create page lists every step in order, with what Adena will show for it (a transaction, or a free signature request), what it costs (the create step) and a short description: 1) create the campaign (deposit, service fee and claim fees; one transaction for every mode and size), 2) sign the link-key message (free, not a transaction; it unlocks this campaign's links, so they can be made again on any device; sign it only on the site it names), 3) register the links (one transaction per batch of links sized as in "Wallet transactions" above, at most 100, or one for the QR), 4) share or print. The start button names the number of approvals in Adena.
- The steps run in order after one press. Each step shows its state (preparing, "Check Adena: approve the transaction / signature request", waiting for the block with the transaction hash, done, or stopped with the reason) before the wallet is asked; the state is announced to screen readers.
- The cost summary shows: the total cost, the gifts, the service fee (the campaign fee and the link fee of every gift, when the realm charges them; not refunded), the claim fees (the claim fee of every gift, when there is one), the link registration and the fee per link (claim fee plus link fee; per claim for a shared QR). The link registration estimates what storing the links on chain costs when they are registered (gas aside): about (card length + 430) × 100 ugnot per link at the default storage price, one link for a shared QR. The total cost is what `CreateCampaign` takes plus that estimate, marked "≈" (for a GRC20 gift, the token amount and the GNOT figure side by side); the create step itself quotes what `CreateCampaign` takes. When there are claim fees, one sentence says that unused claim fees come back when the campaign is closed. The manage page shows the claim fees held or refunded, the claim fees a top-up adds, and the unused fees Close would refund.
- The create page runs the transaction that funds the campaign, then opens the campaign's manage page, which shows the same list (finished steps marked done) and continues with the signature and the registrations.
- The form sends `CreateCampaign` at most once. Once the wallet returns the transaction (or fails after it may have broadcast it), the start button does not come back: the page reads the new campaign's id from the transaction result, or looks it up among the creator's newest campaigns by the key nonce the form gave it, for about 30 seconds. When it still cannot find the campaign, the page says the campaign may already exist and links to "Your campaigns" instead of offering to start again. A request the wallet declined, or a transaction that failed on chain, leaves the form ready to start again.
- Stopping midway (a refused request, a failed transaction, a reload) never loses what is done: the manage page rebuilds the list from the chain and this browser (links not registered) and continues from the first step left when the creator presses Continue. Nothing is asked of the wallet until then.

Shared QR campaigns:

- A shared QR campaign of any size is created with one `CreateCampaign` transaction (no per-gift storage), and a QR top-up on the manage page is one `TopUp`.
- The QR link is registered after the campaign, like any campaign's links.
- The create form says how many claims a shared QR takes per hour (`ConfigJSON().sharedClaimsPerHour`). When a claim hits that limit, the claim page says the QR reached its hourly limit and, when the error gives it, the time it opens again.
- The create form checks the relay status of the keeper that will gatekeep the QR (see "Keeper relay status" below) while a shared QR is selected. A keeper without the keeper role blocks creating (the realm also refuses it as gatekeeper). Any other reason (high gas price, low balance, paused) shows a warning only: the campaign can be created, and claims go through once the keeper relays again.

Message cards:

- The realm accepts a card length of `0` (no cards) or `40..4096` characters. A 40-character card holds the nonce, the tag and the message length, so an empty message only.
- When the realm's card length (`ConfigJSON().cardLen`) is between 1 and 39, the create form explains it and does not create the campaign. Sealing a card of such a length fails with a translated error rather than a range error, and the realm's refusal (`invalid_argument: card length must be 0 or 40..4096`) is shown in the app's own words.

Keeper relay status:

- The keeper publishes whether it relays claims: `relay` in `GET /v1/config`, and the same object alone from `GET /v1/status`: `{ready, reason, keeperRole, roleCheckedAt, gasPrice, maxGasPrice, gasCheckedAt}`. `reason` is `""` or one of `no_keeper_role`, `gas_price_high`, `low_balance`, `paused`; `gasPrice` and `maxGasPrice` are decimal strings in ugnot per 1,000 gas (`"0"` = no cap); the times are unix seconds. While it is not ready, `POST /v1/claims` answers 503 `relay_paused` with the same `reason`.
- The web checks two things itself: the keeper's role on the realm (`IsKeeper(keeper)` over `vm/qeval`) and the chain's gas price (`auth/gasprice`) against the keeper's `maxGasPrice`. When these disagree with the keeper's status, the stricter side wins: the keeper is taken as ready only when neither says otherwise. With several reasons, the page names the most serious one (`no_keeper_role`, then `paused`, `low_balance`, `gas_price_high`).
- A keeper that publishes no relay status (an older keeper, or `GET /v1/status` answering 404) is taken as ready, unless the web's own checks find otherwise. A reason the web does not know reads as `paused`.
- Status changes are shown in a polite live region, so screen readers announce when relaying pauses and when it is available again.

Creator sign-in:

- Only the campaign creator's wallet opens the manage and print pages. When the wallet signs a sign-in message (no fee, nothing is sent; one line, in the sign-data format with the purpose `coo/sign-in`), they stay open for 24 hours. Right after creating a campaign, the signature of the creation tx stands in for it.
- The session is bound to the connection of one account. Switching accounts or disconnecting ends it. Signing out ends it and also forgets the link master keys the page holds in memory.
- It is a UX convenience. The realm decides permissions by the tx signer.

Manage page features:

- Real-time toasts and browser notifications, cumulative claim chart
- Link creation and recovery, CSV export (PINs are exported as a separate file so they can be sent apart from the links), QR
- Revoke, pause, extend, add gifts
- Close: bundles Close and Purge into as few txs as possible. Each tx holds Close and Purge pages within half the block gas limit (`consensus_params` MaxGas, or 1.5B if it cannot be read), and gasWanted is the simulation (`.app/simulate`) usage plus 25% and 2M. A Purge that goes past the remaining storage reverts the whole tx (`inactive`), so simulation decides the number of pages. Without simulation, it uses fixed values: 25M for Close and one Purge page (up to 160M). Each transaction is planned from the campaign as the app's RPC node has it after the previous block; when the node does not show that block within a few seconds, the page stops and asks to press again, and a Close already sent from the page is never sent again. If it stops midway, "Reclaim storage deposit" continues the Purge.
- Shared mode: replace the QR

Claim page behavior:

- Handles closed or purged campaigns first.
- For a PIN campaign, shows the PIN entry screen.
- In shared mode, solves the PoW and also goes through Turnstile when it is configured. With Turnstile, the page first fetches the challenge (`GET /v1/challenge`), then renders the widget with `cData` = lowercase hex SHA-256 of that challenge, and sends a token only together with the challenge it was made for. Every try (claimed or refused) gets a new challenge and a new widget; a challenge about to expire is replaced before the PoW.
- The Turnstile script is loaded only there, on demand. Claim pages (`/c/*`) are served with a Content-Security-Policy of their own that allows Turnstile; every other page allows no third-party script, and the app moves onto or off a claim page with a full page load, so a page that reads link secrets never runs a script a claim page loaded.
- Before a claim goes through the keeper, the page reads its relay status (see "Keeper relay status" above) and checks it again every 10 seconds while the gift waits. While the keeper is not relaying, the page says why in plain words, keeps the keeper's claim button off, and opens the claim with the recipient's own wallet (single-use links); for `gas_price_high` it says that claims resume when the price drops. A shared QR can only be claimed through its gatekeeper, so the page asks the recipient to wait and enables the button again once the keeper relays.
- A `relay_paused` refusal with a `reason` is explained per reason; one without a reason (the keeper's on-chain failure budget) keeps the campaign-level message. Either way, the page reads the relay status again.
- Keeper errors are shown in the app's own words for the codes in "Errors" below, and a generic message for any other code. The keeper's text is shown only for `chain_error` and `unavailable`, on one line, without control or bidirectional characters, and at most 160 characters.
- gasWanted for a direct claim (self-claim) is the simulation usage plus 25% and 2M. Without simulation (for example, the first tx of an account with no public key on chain), it uses fixed values: 40M for ugnot fixed, 50M for lucky, 60M for GRC20 fixed and 70M for GRC20 lucky. If the realm rejects the claim in simulation, or the claim runs out of gas in simulation, the tx is not sent.
- The self-claim option names the card storage refund the recipient's wallet gets back (about 100ugnot per card character). A claim deletes a single-use link's card, so the page reads the message once before the claim and keeps it for the done screen.
- Adena mobile: when sending a request, the web app keeps a random request id, the purpose and the link fragment in localStorage for 30 minutes (if the app opens the callback in a new tab, sessionStorage is empty). The callback URL does not carry the link secret. The returned `?response=` is accepted only when it matches that id, and is deleted once accepted. The address the app reports is saved only after the user confirms it, and fills claim forms for 30 minutes from then; an older one is deleted. The text of a failure response is not shown; only whether it was rejected and a simple error code are shown. The kept request (which holds the link fragment) is also deleted once that link's gift is claimed, before a claim page of another link loads Turnstile, and at the next app start after it expires. The claim page deletes the link secret from `sessionStorage` once the link is claimed, revoked or used up, or its campaign is closed.

### Web environment variables

The build-time `VITE_*` and `COO_*` variables, and the build output, are listed in [operations.md](operations.md) ("Web build variables").
