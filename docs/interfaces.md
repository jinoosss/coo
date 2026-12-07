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
  - **v3 (per campaign, the default for new campaigns)**: when the web app creates a campaign, it puts a 128-bit random nonce in the option `k3=<32 hex characters>`. That campaign's links are derived from the signature of the v2 message below with its first line `Coo link keys v3` (and `nonce: <k3 nonce>`). A leaked signature exposes only that one campaign. The nonce is known only after the campaign exists, so a phishing site cannot collect signatures for future campaigns in advance. The cost is one signature per campaign. Unlike v2, the master does not depend on which of the two valid forms of an ECDSA signature the wallet returns (see the master below).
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

  - A campaign's version is read from its options: `k3=` (v3) first, then `k2=` (v2), else v1. A campaign always derives with the version it was created with, so existing links are recovered the same way.
  - **Anyone who holds a v1 signature can make every v1 link and PIN of that account** (a v2 or v3 signature, only that one campaign). So the message includes the site origin and warns not to sign it on another site. A different origin derives different links. When you move to another domain, back up the links as CSV from the old origin.
  - The signature (64-byte compact secp256k1 `r ‖ s`) gives the following values, in order.
    - v1 and v2: `master = sha256(signature bytes)`, the bytes exactly as the wallet returned them.
    - v3: `master = sha256("coo:master:v3|" ‖ r ‖ s')`, where `s'` is `s` in its low form (`s' = n − s` when `s > n/2`, `n` the secp256k1 order). `(r, s)` and `(r, n − s)` are both valid signatures of the same message, so a wallet returning either form derives the same links.
    - `secret_i = HMAC-SHA256(master, "coo:link:v1|<campaignId>|<i>")`
    - `pin_i`: the first 8 bytes of `HMAC-SHA256(master, "coo:pin:v1|<campaignId>|<i>")` read as an integer, `mod 10^6` (6 digits, zero-padded).
  - If browser storage is lost, signing again with the same wallet derives the range `i = 0…linkCount+25`, matches it against the public keys on chain and recovers the links.
  - The master stays in memory only. Link secrets are cached in `localStorage` (`coo:links:v1:<chainId>:<realm>:<id>`) and can be exported as CSV.

## 2. Claim signature message

```
coo:claim:v1|<chainId>|<realmPath>|<campaignId>|<recipient>|<keeper>
```

- `<realmPath>` is the deployed realm path. The default is `gno.land/r/jinoosss/coo`. Deployed under another namespace (`NAMESPACE=<name>`), it becomes `gno.land/r/<name>/coo`. The realm's own package path (read at init), the keeper's `COO_REALM` and the web app's `VITE_REALM` must all match.

- The link key signs these UTF-8 bytes with ed25519, and the result is sent as 128 hex characters.
- The chain, realm, campaign, recipient and fee recipient (keeper) are all bound into the signature. So someone who intercepts it cannot change where the money goes.
- The realm accepts a claim **only when the signed `keeper` is the submitter**. The submitter is the address of the realm that called the realm directly before (for a direct user call, i.e. MsgCall or MsgRun, the tx signer). The claim fee goes to the submitter (when it holds the keeper role), so this blocks a front-run that copies a keeper tx from the mempool and submits it first to take the fee: the fee always reaches the keeper the link holder chose.
- For a direct submit (self-claim), sign with `keeper = recipient`. The recipient pays the gas and gets no claim fee (it does not hold the keeper role); the fee stays with the campaign.
- Test vectors are in `contracts/scripts/vectors`.

## 3. Realm `gno.land/r/jinoosss/coo` (default path)

### Packages

| Package                             | Kind  | Contents                                                                                                                                       |
| ----------------------------------- | ----- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `gno.land/p/jinoosss/access/v0`     | pure  | `access.Manager`: admin held in `gno.land/p/nt/ownable/v0` (two-step transfer `ProposeAdmin`/`AcceptAdmin`) and numbered roles (`AddRole`, `SetRoleGrantor`, `Grant`, `Revoke`, `Renounce`); each role is granted by the admin or the members of its grantor role. Errors come back as `*access.Error{Code, Detail}`. |
| `gno.land/p/jinoosss/coo/fault/v0`  | pure  | Error codes and `*fault.Error{Code, Detail}`. The realm panics in the form `coo: <code>: <detail>`.                                            |
| `gno.land/p/jinoosss/coo/linkkey/v0`| pure  | Link key cryptography: public key normalization, claim message and signature check, sealed amount commitment (`SealCommit`).                  |
| `gno.land/p/jinoosss/coo/campaign/v0`| pure | Domain model: `Campaign` and `Link` entities, rules (`Check*`), state transitions, `Fees`, input validation, parsing of `AddLinks` entries.     |
| `gno.land/p/jinoosss/coo/v0`        | pure  | Storage: campaigns and indexes, packed links, cards and recipients, per-asset reserve totals. `Store` applies state transitions and storage together. |
| `gno.land/r/jinoosss/coo/access`    | realm | Permission store of the Coo realm and the treasury: admin, roles `keeper` (1), `treasury_manager` (2) and `governance` (3). The two realms only read it (`IsAdmin`, `IsAuthority`, `HasRole`). See "Permissions" below. |
| `gno.land/r/jinoosss/coo/treasury`  | realm | Vault that receives the service fees. The access realm's `treasury_manager` role (id 2) calls `Withdraw`/`WithdrawToken`.                      |
| `gno.land/r/jinoosss/coo`           | realm | Public API. Handles permissions, asset movement (`Asset` interface: ugnot, GRC20), events and query JSON. Rules live in `campaign/v0`, storage in `coo/v0`. |

- Deployed under another namespace (`scripts/deploy.sh <ns>`), every `jinoosss` in every path becomes `<ns>`. See `docs/deploy.md`.
- To release a new version, deploy to a new path (`.../v2`). Deployed packages cannot be changed.

### Campaign modes

| mode     | Links                    | Amount                                                                                                       | Submission                                                   |
| -------- | ------------------------ | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------ |
| `fixed`  | One link per person      | All the same: `pot / maxClaims`                                                                              | The signed keeper (the signature is the authority; keeper = the previous realm, or the tx signer for a user call) |
| `sealed` | One link per person      | Set per link. **Amounts are registered sealed** and revealed at claim (see "Sealed amounts" below)            | The signed keeper (same as fixed)                            |
| `shared` | One active link (QR)     | `pot / maxClaims`                                                                                            | **Only the gatekeeper** can submit. If the gatekeeper loses the keeper role, claims are blocked (the creator changes it with `SetGatekeeper`). Each address receives only once. |

- The gift asset is `ugnot` or the key of a GRC20 token registered in grc20reg (`<token realm path>.<SYMBOL>`).
- The service fee is always in ugnot and goes straight to the fee collector (the treasury address by default).
- **Message card**: the campaign's common message, sealed per link (`cardLen` characters, fixed at creation from the `SetCardLength` value, default 400, 0–4096). The default card is 300 bytes of encrypted card in base64url: nonce 12 + tag 16 + length 2 + 270 bytes of message.
  - The creator pays the storage deposit for the card storage at `AddLinks` (about 100ugnot per character).
  - A claim does not delete the card: the recipient can read it again (`LinkCard`), and the `Claimed` event still carries it. `RevokeLink` deletes it, and `Purge` deletes the rest after close. Only the creator calls them, so the deposit goes back to the creator.
  - In shared mode, the one active link has one card that every recipient reads.
- **Claim fee**: ugnot per gift paid to the keeper that submits a claim (`claimFee`, fixed at creation from the `SetClaimFee` value, default 50,000 = 0.05 GNOT, 0–1,000,000).
  - The creator deposits `maxClaims × claimFee` at `CreateCampaign` and `addClaims × claimFee` at `TopUp` (see "Deposits").
  - `Claim` pays the fee to the submitter (the previous realm; the tx signer for a user call) only if it holds the keeper role in the access realm. A claim sent from any other account (a recipient claiming with their own wallet) pays no fee; it stays in the campaign's `feeReserve`.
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
| `Claim(id, pubKey, recipient, keeper, signature, amount, salt) int64` | Signature. In shared mode, only a gatekeeper with the keeper role | Sends the gift to the recipient. The link card stays (until `RevokeLink` or `Purge`). If the submitter holds the keeper role and the campaign's `claimFee` is above 0, also pays it the claim fee. In shared mode, at most `sharedClaimsPerHour` claims per campaign in a one-hour window (see `SetSharedClaimsPerHour`); beyond it `rate_limited`. Returns the gift amount actually sent. `amount` and `salt` open the seal in sealed mode; other modes pass `0` and `""`. `keeper` is the submitter address bound into the signature and must equal the address of the previous realm (the tx signer for a user call) (`unauthorized`). `recipient` cannot be the coo realm address. |
| `Close(id) int64` | **Creator only** (any time, before or after expiry) | Refunds the remaining gifts and the unpaid claim fees **to the creator** and closes the campaign. Gas is constant regardless of campaign size (about 14M). Does not delete link, card or recipient data (`Purge`). Works during a halt. Returns the gift refund (the fee refund is `refundedFee` in the `CampaignClosed` event). Any other account (keepers included) gets `unauthorized`. **An expired campaign stays as it is until the creator closes it.** The remaining gifts stay deposited in the realm as the creator's share, so nothing is lost. The creator can close it at any time to get them back, or revive it with `Extend`. |
| `Purge(id, maxEntries) bool` | **Creator only**, closed campaigns only | Deletes up to `maxEntries` link keys, recipients and cards per call. A `maxEntries` of 1–100 is used as is; any other value (`0`, negative, above 100) becomes 100 without an error. Returns `true` when everything is deleted, and the campaign becomes `purged`. The released storage deposit goes to the tx signer, that is **the creator** (the web app purges right after closing). This includes the deposit for the address each shared-mode claim adds to the recipient set (about 40B, paid by the gatekeeper). Any other account (keepers included) gets `unauthorized`. A campaign that is not closed gets `invalid_argument`; an already purged one gets `inactive`. Works during a halt. |
| `AddCreator / RemoveCreator / SetOpenCreation` | admin or governance | Creation allowlist. |
| `SetFees(campaignFee, linkFee)` | admin or governance | Service fees (ugnot). Must not overflow even at `maxClaims = 10000`. |
| `SetFeeCollector(addr)` | **admin only** | Fee recipient address. Cannot be the realm itself. Governance cannot call it, because it redirects future fees. |
| `SetCardLength(n)` | admin or governance | Card length for new campaigns (0–4096, default 400). It sets the creator's storage deposit per link; it does not change keeper pay. |
| `SetClaimFee(fee)` | admin or governance | Claim fee (ugnot) of new campaigns (0–1,000,000, default 50,000). Existing campaigns keep the fee they were created with. |
| `SetSharedClaimsPerHour(n)` | admin or governance | Claims one shared campaign takes per one-hour window (1–10,000, default 300). Applies to every shared campaign at once. It bounds what a compromised or dishonest gatekeeper can pay out before the creator pauses (`SetPaused`) or moves (`SetGatekeeper`) the campaign. |
| `SetHalted(bool)` | admin or governance | Emergency stop. Stops claims, link registration (`AddLinks`), `TopUp` and campaign creation. Close, Purge, RevokeLink, Extend, SetPaused, SetGatekeeper and Sweep keep working. |
| `Sweep(asset, to, amount) int64` | **admin only** | Sends to `to` only the part of the realm's `asset` above the reserve total (coins sent straight to the realm, tokens put in by the token issuer). `amount ≤ 0` means all of it. Cannot touch campaign gifts or unpaid claim fees. With no excess, `inactive`. Works during a halt. `Swept` event. |
| `RegisterKeeper(addr, url) / UnregisterKeeper(addr)` | admin or governance | Keeper URL list. `addr` must first hold the `keeper` role in the access realm. Registering again only changes the URL. The URL is `http(s)://`, at most 256 characters. Removing an entry from the list keeps the role (revoke the role in the access realm). |

Permissions (`gno.land/r/jinoosss/coo/access`):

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
- `LinkCard(id, pubKey)`: the sealed card of the link. It stays after a claim; `""` once the link is revoked or the campaign is purged.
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
- At claim time, `amount` and `salt` are revealed, and the realm compares `SealCommit(id, pubKey, amount, salt)` (`gno.land/p/jinoosss/coo/linkkey/v0`) with the first 32 characters of the seal. If they do not match, the result is `bad_signature`.
- After the claim, the amount is public through the `Claimed` event and `LinkJSON.amount`.
- What the amount distribution reveals: the number of links, the pot total and the amounts of links already claimed. The sum of the remaining links (= the remaining pot) is also known.
- **Limitation**: the realm cannot check that the sealed amounts add up to the pot. If the creator seals a total larger than the pot, late claimers receive less. So a claim sends `min(amount, remaining pot)` and records the difference as `shortfall`. The web app splits the pot so the sum is exactly the pot.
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
  - `claimFee`: what the submitter was paid (`0` when it does not hold the keeper role).
  - `card`: the link's message card, which stays stored after the claim.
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
    - The deposit the keeper pays is close to 0 (about 24 bytes, ≈2,400 ugnot, for a fixed claim).
    - When the creator deletes data, the only deposit it gets back is the deposit it paid itself. So the creator never takes deposit the keeper paid.
  - A claim rewrites its whole bucket, so its gas grows with the bucket: about 7.6k gas per key on a local gnodev (22.6M for a 1-link campaign, 26.4M at 500 links when all of them shared one bucket; measured before the claim fee and before claims kept cards). So campaigns spread their links over more buckets as they grow, keeping a bucket at about 128 keys or fewer for random keys:
    - `maxClaims ≤ 128`: one bucket.
    - `129–2,048`: 16 buckets by the first hex character of the public key.
    - `> 2,048`: 256 buckets by the first two hex characters.
    - The campaign's `ShardDepth` (how many leading hex characters pick the bucket: 0, 1 or 2) fixes this decision. It only grows.
    - A TopUp that crosses 128 or 2,048 moves the existing links to the new buckets (crossing 128 also moves the shared-mode recipients).
    - A claim now stays at about 26–27M gas whatever the campaign size: 26.0M in a 1-link campaign, 26.6M at 500 links, 27.0M at 2,101 links (`-simulate only` on a local gnodev, 400-character cards, a fixed ugnot link, submitted by a keeper that holds the role, so the claim fee is paid).
  - A bucket holds at most 256 entries, revoked keys included. This stops the creator from picking keys to pile them into one bucket.
- **Shared-mode recipient set**
  - A sorted string of addresses. A campaign with more than 128 gifts splits it into 32 by the last character of the address (one set per bech32 character).
  - The nodes (about 2KB each) are pre-created in the creator's tx when the campaign is created. A claim only adds the 40-byte address (about 4,000 ugnot of storage deposit, paid by the gatekeeper).
- **Message cards**: stored 16 per node. A claim leaves the card in place; `RevokeLink` and `Purge` delete it. A shared campaign stores no per-gift data (no claim slots), whatever its size.
- Coins attached to a call with no deposit (Claim, AddLinks, Close, etc.) are rejected by the chain: a call that never reads its attached coins fails ("coins were sent but the called function never read them").
- Deposits are taken only in a direct MsgCall: coins attached to a transaction go to the realm it calls first, so a deposit through another realm or `MsgRun` is refused with `payment`.
- Service fees go straight to the fee collector at creation (and TopUp), so Close does not return them.
- A GRC20 Close does not fail when the realm's token balance is below the reserve (for example, when the token issuer moved the realm's balance). It refunds only what the realm actually holds.
  - Campaigns of the same token share one realm balance. So when the balance is short, the campaign that closes first is refunded from the remaining balance (first come, first served). Campaigns that close later receive less or nothing.
  - Close removes that campaign's whole reserve from the ledger. If the realm balance is restored later, that share does not go to the creator. It becomes excess above the reserve total and can be swept with `Sweep`.

| Operation                                               | storage deposit                         | gas                 |
| ------------------------------------------------------- | --------------------------------------- | ------------------- |
| Register 200 links (fixed)                              | 31–34KB / about 3.1–3.4 GNOT            | 430–457M            |
| 1 claim in a 1 / 500 / 2,101-link campaign (ugnot, fixed) | about 24B (≈2,400 ugnot)              | about 26.0M / 26.6M / 27.0M |
| 1 sealed claim (ugnot)                         | 0–24B                                   | about 16.3M         |
| 8 sealed claims in one tx (keeper batching)    | 0–24B each                              | 58.4M, 7.3M per claim |
| 1 shared claim                                          | about 40B (≈4,000 ugnot) for the claimant address | about 27M (as of gno 4c8ca191a) |
| 1 GRC20 claim, address receiving the token for the first time | about 2KB in the token realm (0.2 GNOT) + 24B in coo | about 20.4M |
| Close (independent of campaign size)                    | 0. But in a GRC20 campaign, if the creator's token balance slot is missing (for example, it was deleted when the balance reached 0), the refund transfer creates that slot again (about 2KB, 0.2 GNOT), and the creator who closes pays for it | about 14M |
| Delete data (1 Purge, 2000-link campaign)               | Refunded to the creator (the Purge signer) (up to about 48 GNOT for 25 entries) | about 24M for 10, about 37M for 25, about 59M for 50, about 101M for 100 |

- The fixed claim row was measured after the claim fee and kept cards, with 400-character cards. The other rows were measured earlier (before the current bucket layout, the card check, the claim fee or kept cards, depending on the row), so their gas is not directly comparable; registering links now also pays the card check (see AddLinks below).

- The VM refunds a deposit to the caller of the tx that deleted the storage. A claim deletes nothing (the card stays), and only the creator can `RevokeLink` and `Purge`, so the creator receives the deposit back for cards, link keys and recipients. In shared mode, the gatekeeper pays the deposit for the address a claim adds to the recipient set (about 40B per claim), but that refund also goes to the creator who purges.
- However, on chains where ugnot is a restricted denom (transfers locked), the VM withholds this refund instead of giving it to the signer (`StorageUnlockEvent.refund_withheld`). On such chains the creator's Purge does not get the deposit back. Keeper pay does not depend on refunds: it is the claim fee.
- Link registration cost (measured on gnodev with the earlier 852-character card): 3 links 0.86 GNOT, 10 links 1.69 GNOT.
- Keeper P/L per claim: a fixed ugnot claim uses about 26–27M gas (about 0.027 GNOT at 1 ugnot per 1,000 gas) and locks about 2,400 ugnot of storage deposit; with the default claim fee of 0.05 GNOT the keeper nets about +0.02 GNOT. A claim by an address receiving the GRC20 token for the first time also costs the keeper about 0.17 GNOT of storage deposit in the token realm.
- The keeper's only income is the claim fee of the claims it submits, paid only while its account holds the keeper role. The keeper does not close or purge campaigns.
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
| `GET /healthz`                                            | Always **200** while the process accepts requests (liveness). The body `{status: ok\|low_balance, keeper, balance, minBalance, checkedAt, balanceError?, indexedHeight}` carries the balance state. Use this for deploy checks and restart policies. |
| `GET /readyz`                                             | Same body as `/healthz`. **503** when the balance is below `COO_MIN_BALANCE` (`status: low_balance`) (whether it can accept claims). Load balancers use it to decide whether to send claim traffic. |
| `GET /v1/config`                                          | Returns `{chainId, realm, keeper, minClaimFee, assets?, shared:{enabled, powBits, captchaSiteKey?}, features:{events}}`. `minClaimFee` is `COO_MIN_CLAIM_FEE` (ugnot, as a string; `"0"` accepts any claim fee): this keeper relays a campaign only when its `claimFee` is at least that. `assets` is present only when `COO_ASSET_ALLOWLIST` is on, and lists the assets this keeper relays (absent means all assets). A shared campaign's gatekeeper must be this `keeper` address, and that address must be registered as a keeper in the realm. |
| `GET /v1/challenge?campaignId=N`                          | `{challenge, bits, expiresAt}`. The PoW puzzle for shared claims.                                                                                                                                                                     |
| `POST /v1/claims`                                         | The body is `{campaignId, pubKey, recipient, signature, amount?, salt?, challenge?, nonce?, captcha?}` (sealed mode requires `amount` and `salt`; numbers are also accepted as strings), and the response is `{txHash, height, asset, amount, recipient}` (all numbers are strings). |
| `GET /v1/campaigns/{id}/events?after=<seq>&limit=<n≤100>` | Returns indexed realm events as `{events:[{seq,height,time,txHash,type,campaignId,attrs}], height}`.                                                                                                                                  |
| `GET /v1/campaigns/{id}/stream?after=<seq>`               | Streams events as Server-Sent Events. Each message has `id: seq`, and its data is the event JSON above. Resume with `Last-Event-ID`. Concurrent connections are limited to `COO_MAX_STREAMS` (2000) in total and `COO_MAX_STREAMS_PER_IP` (4) per client IP. Each write to a stream has a 30-second limit: a client that stops reading loses its stream (and its slot). The keeper closes streams right away when it shuts down, and clients reconnect with `Last-Event-ID`. |

### Claim processing order

1. Validates the format, down to the bech32 checksum of the recipient address. If the recipient is the keeper itself or the coo realm address (derived from the realm path the same way gno does), the keeper rejects it with `invalid_argument`, because the realm does not send gifts to itself.
2. Checks the balance gate and the failure breaker (see "On-chain failure budget" below).
3. Verifies the signature locally (keeper is its own address).
4. If there is a challenge, checks the MAC, the expiry, whether the challenge was already used, and the PoW (no chain queries).
5. Reads the campaign with qeval and checks:
   - that the campaign is `active`
   - that the asset is in `COO_ASSET_ALLOWLIST` (only when it is on). If not, the keeper rejects with `asset_not_served` (422), and the user claims with their own wallet. The web app reads `assets` from `/v1/config` and points to the direct claim from the start.
   - that the campaign's `claimFee` is at least `COO_MIN_CLAIM_FEE`. If it is lower, the claim fee does not cover what this keeper needs, so it rejects with `fee_too_low` (`this campaign pays N ugnot per claim, below the M ugnot this keeper needs to repay its gas; claim with your own wallet instead`), and the user can claim with their own wallet.
   - whether claims for the campaign or its creator have failed on chain too often and are briefly blocked. If so, the keeper rejects with `relay_paused` (503) (see "On-chain failure budget" below).
6. For a shared campaign, runs the bot checks **before** looking up the link and the recipient, because the secret of a shared QR is public and anyone can make a signature.
   - that this keeper is the gatekeeper
   - that there is quantity left
   - that there is a challenge (otherwise `challenge_failed`)
   - that the campaign's hourly window is not full: when it already holds `sharedClaimsPerHour` claims (`windowClaims` of `CampaignJSON` against `ConfigJSON`), the keeper rejects with `rate_limited` (429) and the time the window ends, before the Turnstile check and the per-IP slot. The realm configuration is cached like campaign reads; the simulation applies the current limit.
   - that the Turnstile token is valid (when it is on)
7. Checks that the link exists and is not revoked.
8. Checks by mode:
   - fixed/sealed: that the link has not been claimed yet
   - sealed: that `amount` and `salt` open the seal. Otherwise `bad_signature`. Other modes ignore both values.
   - shared: after checking that `HasClaimed` is false, marks the challenge as used and uses one unit of the per-IP quota.
9. Rejects concurrent requests for the same link (for shared, the same recipient).
10. **Simulates.**
    - The limit is 40M gas (ugnot gift, `COO_GAS_WANTED`) or 50M (GRC20 gift, `COO_GAS_WANTED_GRC20`).
    - The storage deposit cap is `COO_MAX_DEPOSIT` per message (an address receiving a GRC20 token for the first time uses about 0.2 GNOT in the token realm. In this case the keeper takes a loss, and the recipient gets that deposit back by emptying the balance).
    - If the simulation fails, the keeper does not broadcast. So the keeper spends no gas on a claim that would fail **against the currently committed state**.
    - The simulation cannot see the mempool. So a claim that passed simulation can still fail on chain (another tx in the same block claimed the link first, the creator paused the campaign, etc.). A tx that fails on chain still pays the full fee. To keep such failures from repeating, the keeper holds failed claims for a while (see batching below).
11. Broadcasts. `gasWanted` is the simulated gas + 20% + 0.5M, and does not exceed the limit.
    - The per-IP count in shared mode is rolled back only when the claim has definitely failed. It is not rolled back when the result is unknown, such as on a timeout.

### Batching (group commit)

A claim tx has a fixed cost unrelated to its messages (signature check, account handling, etc., about 11M gas). So the keeper batches concurrent claims into one tx as several `Claim` messages.

- There is one sender worker, and it sends one tx at a time (because there is one account sequence).
- Claims that arrive while a tx is out queue up and go out together in the next tx, up to `COO_BATCH_MAX`. A claim that arrives while the keeper is idle goes out alone right away, without waiting. So latency does not grow.
- Each message gets its own simulation limit and storage deposit cap (`COO_MAX_DEPOSIT`). The limit of the whole batch is their sum.
- If a batch fails (in simulation or on chain), the keeper simulates the claims one by one. Failing claims get their error as the response, and passing claims are **batched again into one tx**. The keeper does not send one tx per claim. If the rebatched tx also fails, the same process runs once more, and after that the claims go out one by one.
- **A batch that failed on chain** counts once against the failure breaker (its fee was paid), and every campaign in it is sent one claim per tx for 10 minutes. If no claim of it fails when simulated alone (the state that failed it changed back, for example a campaign paused and resumed around it), nobody can be blamed, so its claims are not batched again: they go out one by one, where a failure is the claim's own.
- Claims whose requests were abandoned during the recheck (the connection dropped or timed out) are not sent. After a batch failed on chain they are still simulated alone: one that fails is counted and held like any other, and the others are held for 1 minute before they are dropped. Leaving does not make a claim from a failed batch free to try again.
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

(Measured on gnodev, before the current bucket layout, the claim fee and kept cards: the rows show what batching saves, not current totals. A lone fixed claim now measures about 26–27M, see "Storage layout and costs". The larger values in the 8 row are sealed claims, which cost about 0.5M more per claim for the seal check.)

### On-chain failure budget

A claim that passed simulation can still fail on chain, and the keeper pays the full fee. Someone can also cause this on purpose: a link holder can claim the same link first with their own wallet, or the creator can pause the campaign or revoke the link in between. So the keeper counts claims that failed on chain ("Claims that failed on chain" above).

- The sender worker counts each outcome itself, whether or not the request is still connected. A client that drops the connection after its claim went out does not keep a failure off the counts.
- If claims for one campaign fail `COO_FAIL_PER_CAMPAIGN` (3) times within `COO_FAIL_WINDOW` (1 hour), the keeper rejects claims for that campaign with `relay_paused` (503) for `COO_FAIL_COOLDOWN` (1 hour).
- If one creator's campaigns fail `COO_FAIL_PER_CREATOR` (5) times in total, the keeper rejects all of that creator's campaigns for the same time. This stops failures spread across campaigns.
- Failure breaker: if `COO_BREAKER_FAILURES` (10) or more txs fail on chain within `COO_BREAKER_WINDOW` (10 minutes), and they are at least `COO_BREAKER_RATIO` (0.25) of the claims included in blocks in that time, the keeper rejects all claims with `relay_paused` for `COO_BREAKER_PAUSE` (5 minutes) and alerts `COO_ALERT_WEBHOOK_URL`. Each failed tx counts once: a lone claim's tx, or a batch whoever is to blame. A claim blamed for a failed batch counts against its campaign and creator only, so the batch's fee is not counted twice. Because of the ratio condition, rare race failures during heavy traffic do not open it.
- Claims rejected in simulation cost no fee, so they are not counted. Claims with an unknown result are not counted either.
- The rejection happens before the link lookup and the Turnstile check. Setting a number to `0` turns that check off.
- The counts live only in the keeper process memory and start over on restart.

### Shared QR bot defense

- **challenge**: in the form `<campaignId>.<expiry>.<bits>.<random>.<mac>`.
  - The mac is the first 16 bytes of `HMAC-SHA256(COO_CHALLENGE_SECRET, "coo:challenge:v1|"+body)`. With `COO_CHALLENGE_BIND_IP=true`, it is computed over `"coo:challenge:v2|"+<client IP key>+"|"+body`, so the challenge works only from the network that received it (off by default; switching between Wi-Fi and mobile data while solving requires fetching a new one).
  - The server stores no state. A challenge expires after 5 minutes and can be used once.
  - The keeper checks the MAC, expiry, use and PoW before querying the chain. Requests with a forged challenge or a reused one are rejected without using RPC or Turnstile.
  - Shared claims without a challenge and claims that fail Turnstile are rejected after one campaign query. Link and recipient lookups (`LinkJSON`, `HasClaimed`) happen only after these checks pass.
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

The error body is `{"error":{"code","message"}}`.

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
| 503  | `unavailable`, `halted`, `keeper_low_balance`, `relay_paused` |

`rate_limited` (429) is used for the per-IP request limit, the per-IP claim limit of shared campaigns, the 1-minute wait for links and recipients that failed on chain, and a shared campaign that already took its claims of the hour (the realm's `sharedClaimsPerHour`; also when the realm refuses a claim with `rate_limited`). `claim_in_progress` (409) is used when a claim for the same link is in progress, or when the result of the previous claim is not known yet (1 minute). `relay_paused` (503) is used for claims of campaigns and creators caught by the on-chain failure budget, and for all claims while the failure breaker is open. The error message tells the user to claim with their own wallet (for shared campaigns, to try again later).

### Environment variables

| Variable                                         | Default                       | Description |
| ------------------------------------------------ | ----------------------------- | ----------- |
| `COO_KEEPER_ADDR` | `:8095` | Listen address. `:8095` is all interfaces. Behind a proxy, bind to `127.0.0.1:8095` (see `COO_TRUST_PROXY` below). On a non-dev chain, an address that is not loopback logs a warning at startup. |
| `COO_RPC_URL`                                    | `http://127.0.0.1:26657`      |             |
| `COO_CHAIN_ID`                                   | `dev`                         | If it differs from the chain id the realm reports at startup, the keeper does not start. Must be set explicitly when `COO_KEEPER_MNEMONIC` is set (the `dev` default applies only without a key). Until the realm answers, a non-dev keeper retries with backoff (1s doubling up to 30s, each retry logged) and serves nothing; the dev chain only warns. |
| `COO_REALM`                                      | `gno.land/r/jinoosss/coo`     |             |
| `COO_KEEPER_MNEMONIC`                           | The dev `keeper` key on the dev chain | Required on non-dev chains. The public mnemonics in `config/dev-accounts.json` (platform, alice, keeper, bob) are all refused on non-dev chains. |
| `COO_GAS_WANTED` | `40000000` | Gas limit for ugnot gift claims (must be greater than 0). In practice the keeper uses the simulated value + a margin. Measured on gnodev (gno 4c8ca191a, before the claim fee): fixed claim about 22M (about 27M requested), shared claim about 27M (about 33M requested), sealed claim about 30M. A fixed claim paying the claim fee to a keeper with the role now measures about 26–27M. |
| `COO_GAS_WANTED_GRC20` | `50000000` | Gas limit for GRC20 gift claims (must be greater than 0). |
| `COO_MAX_GAS_PRICE` | (none) | Cap on the chain gas price when `COO_GAS_FEE=auto`. The unit is ugnot per 1000 gas (`3`, `2.5`). Above it, the keeper does not send the tx and rejects with `unavailable`, so the user claims with their own wallet. Choose it so that the fee of a claim sent alone (gas price × its gasWanted; a fixed claim uses about 26–27M gas) stays below the claim fee of the campaigns it relays (50,000ugnot by default); batched claims use much less gas per claim. `0` or empty means no cap. |
| `COO_ASSET_ALLOWLIST` | (none: all assets) | List of GRC20 token keys this keeper relays (comma-separated, `gno.land/r/demo/defi/foo20.FOO`). ugnot is always relayed. Claims for tokens not in the list are rejected with `asset_not_served` (422). This also applies to shared campaigns where this keeper is the gatekeeper. A claim by an address receiving the token for the first time is a loss, because the keeper pays for that address's balance slot (about 2KB, about 0.2 GNOT, more than the default claim fee). The recipient gets that deposit back by emptying the balance (the token realm deletes the empty balance slot, and the chain refunds the deposit to whoever deleted it). So claims to new addresses are not just a cost but a path that drains the keeper's GNOT. `COO_ASSET_ALLOWLIST` only limits which tokens are relayed. It cannot close this path if you list a token with a faucet or a cheap supply. Anyone can create a token campaign, so list only tokens that are valuable to their holders. Later there may be an option to charge creators a fee based on the allowlist. |
| `COO_GAS_FEE` | `auto` | `auto` (recommended) computes `auth/gasprice × 1.2` per tx and respects `COO_MAX_GAS_PRICE`. A fixed value (a ugnot amount such as `50000ugnot`) is also allowed. A fixed value is paid as is on every tx regardless of gas, ignores `COO_MAX_GAS_PRICE`, and is rejected by the chain if it is below the chain's minimum gas price times the gasWanted of a batch tx (about 60M for 8 claims). If the format is wrong, the keeper does not start. If `COO_MIN_CLAIM_FEE` is set and the fixed fee is larger than it, a claim sent alone for a campaign paying that claim fee loses money, so the keeper logs a notice at startup. |
| `COO_MIN_CLAIM_FEE` | `0` | Claims of campaigns whose `claimFee` (ugnot) is lower are refused with `fee_too_low` (422), telling the user to claim with their own wallet. `0` accepts any fee. Replaces `COO_MIN_CARD_LEN`. |
| `COO_BATCH_MAX`                                  | `8`                           | Cap on the number of claims batched into one tx (1–50). `1` turns batching off. |
| `COO_MAX_DEPOSIT`                                | `1000000ugnot`                | Cap on the storage deposit one claim may take. A fixed claim locks about 2,400ugnot (24 bytes), a shared claim about 4,000ugnot (the claimant address), and a GRC20 gift to a first-time holder about 0.2 GNOT in the token realm. |
| `COO_FAIL_PER_CAMPAIGN` / `COO_FAIL_PER_CREATOR` | `3` / `5` | Claims of a campaign / creator that failed on chain this many times within `COO_FAIL_WINDOW` are rejected with `relay_paused` (503) for `COO_FAIL_COOLDOWN` ("On-chain failure budget"). `0` turns it off. |
| `COO_FAIL_WINDOW` / `COO_FAIL_COOLDOWN` | `1h` / `1h` | The period for counting failures and the rejection period. Must be greater than 0. |
| `COO_BREAKER_FAILURES` | `10` | If this many claims fail on chain within `COO_BREAKER_WINDOW` (default `10m`), and they are at least `COO_BREAKER_RATIO` (default `0.25`, above 0 and at most 1) of the claims included in blocks, the keeper rejects all claims with `relay_paused` for `COO_BREAKER_PAUSE` (default `5m`) and alerts `COO_ALERT_WEBHOOK_URL`. `0` turns it off. Duration values must be greater than 0. |
| `COO_MIN_BALANCE` | `1000000` | If the keeper balance is below this value, claims are rejected with `keeper_low_balance` (503) and `/readyz` returns 503 (`/healthz` returns 200). `0` turns it off. |
| `COO_BALANCE_INTERVAL`                           | `30s`                         |             |
| `COO_ALERT_WEBHOOK_URL`                          | (none)                        | Alerts on low balance and recovery, and when the failure breaker opens. The body is `{"text","content"}`, so both Slack and Discord formats work. While the low balance lasts, it alerts again every 6 hours. |
| `COO_INDEXER`                                    | `true`                        | Turns on the event indexer and SSE. |
| `COO_INDEX_INTERVAL`                             | `2s`                          |             |
| `COO_INDEX_BACKFILL`                             | `2000`                        | How many recent blocks to scan from when the store is empty. If `COO_DATA_DIR` has a cursor, this is ignored and indexing continues from the saved position. It means the same thing for either event source. |
| `COO_INDEX_SOURCE` | `rpc` | The indexer's event source. `rpc` walks blocks one by one through `COO_RPC_URL` (`blockchain`, `block`, `block_results`). `txindexer` fetches the Coo txs of a block range at once from the GraphQL API of the gnolang tx-indexer (up to 10,000 blocks per poll). If one fetch returns 1,000 or more txs, the indexer assumes the result may be truncated, drops the last height and indexes only up to the height before it (the next poll fetches again from that height). If all txs are at the first height of the range, it reads that height to the end, split by tx index, and indexes only up to that height. Both sources produce the same events. `txHash` is `base64(sha256(tx))` in both, so it matches the `txHash` of the claim response. qeval queries and claim sending use RPC regardless of the source. If the source reports height 0, the indexer waits instead of treating it as a reset. Ranges with missing block meta are retried, not skipped. If a fetch fails, the next poll range is halved (at least 1 block), and it doubles back on each success. Chain reset detection follows `COO_INDEX_RESET_AFTER`. |
| `COO_INDEX_RESET_AFTER` | `5m` | The indexer records the hash of a block about 64 blocks below the indexed height. If the source's hash for that block differs, it treats the chain as changed, deletes the stored events right away and reindexes (at startup this also catches a chain that was reset while the keeper was down and has passed the old height. While running, a chain that was reset during a brief source outage and has passed the old height is caught by reading the recorded block's hash again before moving the record to a new block). If the hash matches, the source is only behind, so nothing is deleted no matter how long it lags. Only when the hash cannot decide (the source is below the recorded block, or the hash query fails) does the indexer treat a source that stays below the indexed height for this duration as a reset. seq keeps increasing after a reset. |
| `COO_EVENT_RETENTION` | `4320h` (180 days) | Indexed events whose block is older than this are dropped, checked once an hour (a Go duration, e.g. `720h`). `0` keeps them forever. Seq numbers and the cursor are not affected: a client resuming with an older `after` or `Last-Event-ID` simply starts at the oldest event kept. |
| `COO_TX_INDEXER_URL`                             | (none)                        | Required when `COO_INDEX_SOURCE=txindexer`. Give a GraphQL endpoint (`https://dev.indexer.gnoswap.io/graphql/query`) or a base URL (`/graphql/query` is appended if there is no path). If the chain id of the tx-indexer's latest block differs from `COO_CHAIN_ID` at startup, the keeper does not start. If the tx-indexer does not respond yet, a non-dev keeper retries with backoff until it does (like the realm check above); the dev chain only warns and keeps polling. |
| `COO_DATA_DIR` | (none) | pebble store directory. Keeps the indexed events and the cursor (including the recorded block hash), used PoW challenges, per-IP claim counts and the challenge secret across restarts. Empty keeps everything in memory only. If the chain id or realm changes, the events are deleted and reindexed. pebble locks the directory, so only one keeper uses a directory. Deleting it only reindexes the backfill range; funds are not affected. Required on non-dev chains while shared campaigns are on (`COO_SHARED=true`): without it a restart would let recent challenges be replayed and reset the per-IP counts, so the keeper does not start (with the test-only `COO_SHARED_ALLOW_NO_CAPTCHA=true` it only warns). |
| `COO_SHARED` | `true` | Turns on the shared campaign gatekeeper role. Non-dev chains need Turnstile (below). |
| `COO_CHALLENGE_SECRET` | The value stored in `COO_DATA_DIR`, otherwise random at startup | If set, it must be **at least 32 bytes** (e.g. `openssl rand -hex 32`). If it is shorter, the keeper does not start on non-dev chains (the dev chain only warns). This prevents offline brute force from a single issued challenge. If it is empty and `COO_DATA_DIR` is set, the first generated value (32 bytes) is stored and reused. Without `COO_DATA_DIR`, it changes on every restart and issued challenges become invalid. |
| `COO_POW_BITS` | `18` | PoW difficulty (0–32, `0` means 18). |
| `COO_SHARED_PER_IP`                              | `3`                           | Claims allowed per IP per campaign. `0` means no limit. |
| `COO_SHARED_IP_WINDOW`                           | `24h`                         |             |
| `COO_TURNSTILE_SECRET` / `COO_TURNSTILE_SITEKEY` | (none) | Set both or leave both empty. |
| `COO_TURNSTILE_HOSTNAMES` | The hosts of `COO_CORS_ORIGINS` | Site hosts to accept Turnstile tokens from (comma-separated, case-insensitive). `*` accepts tokens from any site and cannot be combined with host names. With `*`, or with `COO_CORS_ORIGINS=*` and this value unset, hostnames are not checked, so a keeper with Turnstile on for shared campaigns does not start on non-dev chains (the dev chain only warns and skips the hostname check). |
| `COO_SHARED_ALLOW_NO_CAPTCHA` | `false` | Accepts shared campaigns without Turnstile on non-dev chains. An escape hatch for testing. |
| `COO_CHALLENGE_BIND_IP` | `false` | Binds the challenge to the client IP (key) that received it. This stops bot farms that pass solutions to other networks, but a phone that changes networks must fetch a new challenge. |
| `COO_RATE_LIMIT_PER_MIN` | `30` | `GET /v1/challenge` and `POST /v1/claims` requests allowed per IP per minute, as a token bucket: a client may send this many at once (the burst), then one more each `60s / value` as its bucket refills. `0` turns it off. `make keeper` runs with 600. |
| `COO_READ_RATE_LIMIT_PER_MIN` | `300` | Event queries (`/events`) and stream connections (`/stream`) allowed per IP per minute, as a token bucket like `COO_RATE_LIMIT_PER_MIN`. `0` turns it off. Each limiter keeps at most 100,000 client buckets (a full bucket is dropped); while all are in use, new clients are refused. |
| `COO_MAX_STREAMS` / `COO_MAX_STREAMS_PER_IP` | `2000` / `4` | The total cap on concurrent SSE streams, and the cap per client IP (per /64 for IPv6, and `COO_IPV6_48_FACTOR` times that per /48). With the defaults, filling every slot takes 500 IPs. Each stream uses one connection (file descriptor). `0` uses the default. |
| `COO_TRUST_PROXY` | `false` | With `true`, the keeper uses the client IP passed by the proxy. By default this is the **last** hop of X-Forwarded-For (the value the proxy appended). Values that do not parse as an IP are ignored, and the connection address is used. IPv6 is counted per /64, and counted once more per /48 (`COO_IPV6_48_FACTOR`). Without `COO_TRUSTED_PROXIES`, every direct peer is trusted as a proxy, so on non-dev chains the keeper does not start unless `COO_KEEPER_ADDR` is loopback (`127.0.0.1`, `::1`, `localhost`) (the dev chain only warns). To fix it, bind the keeper to `127.0.0.1:8095` behind a proxy on the same host, or list the proxy in `COO_TRUSTED_PROXIES`. |
| `COO_TRUSTED_PROXIES` | (none: trust direct peers) | Trusted proxy IPs and CIDRs (comma-separated). When set, only requests from these ranges have their forwarded values trusted, and X-Forwarded-For is read from the right, skipping hops in these ranges. With two proxy tiers, such as Cloudflare → nginx, list both. |
| `COO_CLIENT_IP_HEADER` | (none: X-Forwarded-For) | The header where the trusted proxy puts the client IP (e.g. `CF-Connecting-IP`). Used only with `COO_TRUST_PROXY=true`. If it is set while `COO_TRUSTED_PROXIES` is empty and `COO_KEEPER_ADDR` is not loopback, the keeper does not start on non-dev chains. |
| `COO_IPV6_48_FACTOR` | `8` | The per-IP limits (`COO_RATE_LIMIT_PER_MIN`, `COO_READ_RATE_LIMIT_PER_MIN`, `COO_SHARED_PER_IP`, `COO_MAX_STREAMS_PER_IP`) count IPv6 clients per /64. One site can use a whole /48 (65,536 /64s), so the /64s in the same /48 together get at most this multiple of each limit. Example: with the defaults, one /48 gets up to 240 claim requests per minute, 24 claims per shared campaign and 32 streams. `0` turns off the /48 tier. IPv4 stays per single address. |
| `COO_CORS_ORIGINS` | `*` | Allowed browser origins (comma-separated). Also the default for the hosts that accept Turnstile tokens (`COO_TURNSTILE_HOSTNAMES`). |
| `COO_CLAIM_TIMEOUT` | `90s` | The total limit for one claim request (including chain queries, queue wait and sending). Must be greater than 0. Each tx has its own 60-second limit from when it leaves the queue. |
| `COO_LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error`. An invalid value logs a warning and uses `info`. |

`COO_CLOSE_INTERVAL`, `COO_CLOSE_GRACE`, `COO_GAS_WANTED_CLOSE` and `COO_MIN_CARD_LEN`, which older keepers read, are no longer used. If they remain in the env file, the keeper ignores them and only logs a warning at startup.

At startup the keeper also checks that its account holds the keeper role in the realm and logs a warning if it does not (it still starts): without the role, the claims it submits pay it no claim fee and it cannot gatekeep shared campaigns.

Value formats:

- Boolean values (`COO_TRUST_PROXY`, `COO_INDEXER`, `COO_SHARED`, `COO_CHALLENGE_BIND_IP`, `COO_SHARED_ALLOW_NO_CAPTCHA`) use Go's `strconv.ParseBool` format (`true`/`false`/`1`/`0`/`TRUE` etc.). With any other value, the keeper does not start. Empty means the default.
- If a limit or count value (`COO_RATE_LIMIT_PER_MIN`, `COO_READ_RATE_LIMIT_PER_MIN`, `COO_SHARED_PER_IP`, `COO_POW_BITS`, `COO_MIN_BALANCE`, `COO_MIN_CLAIM_FEE`, `COO_INDEX_BACKFILL`, `COO_MAX_STREAMS`, `COO_MAX_STREAMS_PER_IP`, `COO_IPV6_48_FACTOR`, `COO_FAIL_PER_CAMPAIGN`, `COO_FAIL_PER_CREATOR`, `COO_BREAKER_FAILURES`) is negative, a duration is negative, or a gas limit (`COO_GAS_WANTED*`) is 0 or less, the keeper does not start.

Shutdown (SIGTERM/SIGINT):

- The keeper stops accepting new connections and closes SSE streams right away (the web app reconnects with `Last-Event-ID`).
- It waits for in-flight claims for up to `COO_CLAIM_TIMEOUT`+1 second (at most 30 seconds). Requests still left after that are disconnected. Txs already sent may land on chain, and the web app checks the chain again for the claim. The exit code is 0 even when it ends this way.

Profile files:

- `config/dev-gnoswap.env`: public settings for dev.gnoswap (committed). `make keeper-gnoswap` (`scripts/keeper-gnoswap.sh`) reads it.
- `config/dev-gnoswap.env.local`: secrets (`COO_KEEPER_MNEMONIC`, `COO_CHALLENGE_SECRET`, `COO_ALERT_WEBHOOK_URL`). Ignored by git; create it by copying `config/dev-gnoswap.env.local.example`. It is read after the file above, so it can override the same variables.
- If `COO_REALM` is left empty, the keeper default (`DefaultRealm` in `keeper/internal/config/config.go`) is used.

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

Wallet transactions:

- Every wallet transaction is sized by `.app/simulate` with the same messages and attached coins (+25% + 2M, at most half the block gas limit). A transaction the realm refuses in simulation is never sent. Size-aware fixed limits apply only when the account's public key is unknown (`web/src/lib/coo.ts`, set about 1.5× above the measurements in "Storage layout and costs").
- With `VITE_MAX_GAS_PRICE`, no wallet transaction is sent while the chain's gas price (`auth/gasprice`) is above it; the user is told to try again later.

Creating a campaign (step by step):

- Before anything is asked of the wallet, the create page lists every step in order, with what Adena will show for it (a transaction, or a free signature request), what it costs and why it is needed: 1) create the campaign (deposit, service fee and claim fees; one transaction for every mode and size), 2) sign the link-key message (free, not a transaction; it unlocks this campaign's links, so they can be made again on any device; sign it only on the site it names), 3) register the links (one transaction per 100 links, or one for the QR; storage deposit shown), 4) share or print. The start button names the number of approvals in Adena.
- The steps run in order after one press. Each step shows its state (preparing, "Check Adena: approve the transaction / signature request", waiting for the block with the transaction hash, done, or stopped with the reason) before the wallet is asked; the state is announced to screen readers.
- The deposit summary shows the claim fee per gift and its total, and says where it goes. The manage page shows the claim fees held or refunded, the claim fees a top-up adds, and the unused fees Close would refund.
- The create page runs the transaction that funds the campaign, then opens the campaign's manage page, which shows the same list (finished steps marked done) and continues with the signature and the registrations.
- Stopping midway (a refused request, a failed transaction, a reload) never loses what is done: the manage page rebuilds the list from the chain and this browser (links not registered) and continues from the first step left when the creator presses Continue. Nothing is asked of the wallet until then.

Shared QR campaigns:

- A shared QR campaign of any size is created with one `CreateCampaign` transaction (no per-gift storage), and a QR top-up on the manage page is one `TopUp`.
- The QR link is registered after the campaign, like any campaign's links.
- The create form says how many claims a shared QR takes per hour (`ConfigJSON().sharedClaimsPerHour`). When a claim hits that limit, the claim page says the QR reached its hourly limit and, when the error gives it, the time it opens again.

Creator sign-in:

- Only the campaign creator's wallet opens the manage and print pages. When the wallet signs a sign-in message (no fee, nothing is sent), they stay open for 24 hours. Right after creating a campaign, the signature of the creation tx stands in for it.
- The session is bound to the connection of one account. Switching accounts or disconnecting ends it.
- It is a UX convenience. The realm decides permissions by the tx signer.

Manage page features:

- Real-time toasts and browser notifications, cumulative claim chart
- Link creation and recovery, CSV export (PINs are exported as a separate file so they can be sent apart from the links), QR
- Revoke, pause, extend, add gifts
- Close: bundles Close and Purge into as few txs as possible. Each tx holds Close and Purge pages within half the block gas limit (`consensus_params` MaxGas, or 1.5B if it cannot be read), and gasWanted is the simulation (`.app/simulate`) usage plus 25% and 2M. A Purge that goes past the remaining storage reverts the whole tx (`inactive`), so simulation decides the number of pages. Without simulation, it uses fixed values: 25M for Close and one Purge page (up to 160M). If it stops midway, "Reclaim storage deposit" continues the Purge.
- Shared mode: replace the QR

Claim page behavior:

- Handles closed or purged campaigns first.
- For a PIN campaign, shows the PIN entry screen.
- In shared mode, solves the PoW and also goes through Turnstile when it is configured. With Turnstile, the page first fetches the challenge (`GET /v1/challenge`), then renders the widget with `cData` = lowercase hex SHA-256 of that challenge, and sends a token only together with the challenge it was made for. Every try (claimed or refused) gets a new challenge and a new widget; a challenge about to expire is replaced before the PoW.
- The Turnstile script is loaded only there, on demand. Claim pages (`/c/*`) are served with a Content-Security-Policy of their own that allows Turnstile; every other page allows no third-party script, and the app moves onto or off a claim page with a full page load, so a page that reads link secrets never runs a script a claim page loaded.
- Keeper errors are shown in the app's own words for the codes in "Errors" below, and a generic message for any other code. The keeper's text is shown only for `chain_error` and `unavailable`, on one line, without control or bidirectional characters, and at most 160 characters.
- gasWanted for a direct claim (self-claim) is the simulation usage plus 25% and 2M. Without simulation (for example, the first tx of an account with no public key on chain), it uses fixed values: 40M for ugnot fixed, 50M for lucky, 60M for GRC20 fixed and 70M for GRC20 lucky. If the realm rejects the claim in simulation, the tx is not sent.
- Adena mobile: when sending a request, the web app keeps a random request id, the purpose and the link fragment in localStorage for 30 minutes (if the app opens the callback in a new tab, sessionStorage is empty). The callback URL does not carry the link secret. The returned `?response=` is accepted only when it matches that id, and is deleted once accepted. The address the app reports is saved only after the user confirms it. The text of a failure response is not shown; only whether it was rejected and a simple error code are shown. The kept request (which holds the link fragment) is also deleted once that link's gift is claimed, and at the next app start after it expires.

### Web environment variables (build time, all public)

| Variable           | Default                                     | Description                                           |
| ------------------ | ------------------------------------------- | ----------------------------------------------------- |
| `VITE_CHAIN_ID`    | `dev`                                       |                                                       |
| `VITE_RPC_URL`     | `http://127.0.0.1:26657`                    |                                                       |
| `VITE_REALM`       | `gno.land/r/jinoosss/coo` (`src/config.ts`) | Must match the keeper's `COO_REALM`. The GRC20 Approve spender (realm address) is derived directly from this path (the first 20 bytes of `sha256("pkgPath:" + path)`), and creation and adding gifts are refused if `ConfigJSON().address` over RPC differs. Must be set if the deploy script changed the realm path. |
| `VITE_KEEPER_URL` | `http://127.0.0.1:8095`                     |                                                       |
| `VITE_SITE_ORIGIN` | (none: the origin the page was opened on)   | The site's canonical origin (e.g. `https://coo.example`). Link URLs and the link key message use this value, and link creation, registration and recovery are blocked on other origins. |
| `VITE_SITE_URL`    | (`VITE_SITE_ORIGIN`)                        | Base for absolute URLs in link previews (`og:image`). Without both, the image URL is relative, and some crawlers cannot read the preview image. |
| `VITE_DEV_WALLET`  | (off)                                       | `true` bundles the dev wallet. Usable only when the chain id is `dev`; a build for another chain fails. |
| `VITE_MAX_GAS_PRICE` | (none: no limit; deployable builds warn)  | Highest chain gas price wallet transactions are sent at, in ugnot per 1000 gas (the unit of the keeper's `COO_MAX_GAS_PRICE`, decimals allowed: `3`, `2.5`). Above it the app sends nothing and says so. The build refuses a value that is not a positive number with at most 6 decimals. |

- The build (`vite build`) fails if any of `VITE_CHAIN_ID`, `VITE_RPC_URL` or `VITE_KEEPER_URL` is missing (`VITE_REALM` is optional because its default is the canonical path). The defaults above are for the dev server (`pnpm dev`). Builds that are not deployed (CI) allow the defaults with `COO_ALLOW_DEV_DEFAULTS=1`.
- Production builds do not produce source maps.
- Build-only settings (not bundled): `COO_CSP` (`enforce` by default; `report-only` sends the policies as `Content-Security-Policy-Report-Only`; `off` drops them and is refused on deployable builds, accepted only for previews and `COO_ALLOW_DEV_DEFAULTS` builds), and `COO_HSTS_INCLUDE_SUBDOMAINS=true`, which adds `includeSubDomains` to `Strict-Transport-Security` (it binds every subdomain of the site's domain to HTTPS for a year: only for an operator who controls the whole domain).

- `make web` uses `.env.development` (local gnodev).
- `make web-gnoswap` uses `.env.gnoswap` (dev.gnoswap, dev wallet off) through `pnpm dev --mode gnoswap`. `.env.local` takes precedence over mode files if it exists, so put local tweaks in `.env.gnoswap.local`.
