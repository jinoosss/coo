# Security: creating and managing links

**English** | [한국어](security.ko.md)

A Coo link is a bearer token for a gift: whoever holds its secret can claim it. This document explains how links are created, stored, handed out, claimed and managed, what protects each step, and what does not. Exact formats are in [interfaces.md](interfaces.md); the component layout is in [architecture.md](architecture.md).

## What is protected, and from whom

| Asset | Where it lives | Threats |
| ----- | -------------- | ------- |
| Deposited gifts | Coo realm | Theft by anyone other than the rightful recipient; loss when a campaign ends. |
| Link secrets | Creator's browser, URLs handed to recipients | Interception, leaks through logs or referrers, scripts injected into the page. |
| The creator's link-key signature | Computed in the browser, never stored | Phishing sites asking for the same signature. |
| Keeper GNOT | Keeper account | Being made to pay gas for claims that fail or that drain it. |

The adversaries considered are: a stranger who intercepts or guesses a link, a phishing site, a dishonest or compromised keeper, anyone watching the mempool, bots farming a shared QR, a token issuer, and a creator who misbehaves toward recipients.

## Anatomy of a link

```
https://<site>/c/<campaignId>#k=<secret>
```

- `secret` is 32 random-looking bytes (base64url, 43 chars). It is the ed25519 seed of the link key, or, for a PIN campaign, the input to `scrypt(PIN, "coo:pin:v1|" ‖ secret)` that yields the seed.
- **The secret is only in the URL fragment.** Browsers do not send the fragment to servers, so it never reaches the web host, the keeper or the chain.
- **Only the public key goes on chain** (`AddLinks`), with an optional seal (lucky gifts) and an encrypted message card.

## Creating links

### Deterministic derivation from one wallet signature

The creator's wallet signs a fixed text with Adena `SignArbitrary`. It is not a transaction and costs nothing. Adena signs deterministically (RFC 6979), so the same wallet always produces the same signature, and every link can be derived again later:

```
master   = sha256(signature)
secret_i = HMAC-SHA256(master, "coo:link:v1|<campaignId>|<i>")
pin_i    = HMAC-SHA256(master, "coo:pin:v1|<campaignId>|<i>")[:8] as an integer mod 10^6
```

**Per-campaign keys (v3, the default for new campaigns; v2 before it).** At creation the web app stores a 128-bit random nonce in the campaign options (`k3=<32 hex>`; older campaigns `k2=`). The signed message names the site, chain, realm, account, campaign and nonce (its first line is `Coo link keys v3` or `v2`):

```
Coo link keys v3
site: <web origin>
chain: <chainId>
realm: <realm>
account: <creator address>
campaign: <campaignId>
nonce: <k3 nonce>

Sign only on <web origin>. This signature unlocks the gift links of campaign #<campaignId>: never sign this message for another site.
It is not a transaction and costs nothing.
```

- A phished v2 or v3 signature exposes **one campaign**, not the account.
- An ECDSA signature `(r, s)` is equally valid as `(r, n − s)`. v2 hashes the signature bytes as the wallet returned them, so a wallet that one day returned the other form would derive other links. v3 hashes `r` and the low form of `s` (`master = sha256("coo:master:v3|" ‖ r ‖ s_low)`), so both forms derive the same links. Each campaign keeps deriving with the version it was created with: v1 and v2 links are recovered exactly as before.
- The nonce exists only once the campaign is on chain, so a phishing site cannot collect signatures for campaigns that do not exist yet.
- Campaigns created before nonces keep the account-wide **v1** message, whose signature derives every v1 link and PIN of the account.

**Checks before any link is derived** (`web/src/lib/masterKey.ts`):

- The connected wallet must be the campaign's creator. A link made with another account's key could be registered but never recovered.
- The returned signature must verify for that account over the exact message. A wallet that signs something else would derive links it cannot derive again.
- The master key lives only in memory for the page session. It is dropped when the wallet disconnects or switches accounts, and never written to storage.
- The signature request never comes unannounced: creating a campaign shows every step first (interfaces.md, "Creating a campaign"), and the signature step says, before Adena opens, that it is free, not a transaction, unlocks this campaign's gift links, and should be signed only on the site it names. A creator who sees a Coo link-key request without that step on screen should refuse it.

### Pinning the site origin

The message names the site origin, and a different origin derives different links. With `VITE_SITE_ORIGIN` set (recommended in production), link URLs and the message always name the canonical site, and creating, registering and recovering links is **blocked on any other origin** (for example a staging address). This keeps links recoverable on the real domain and makes a lookalike page's request visibly different. Wallets do not verify the origin of a `SignArbitrary` request, so the origin line helps users notice phishing; it does not prevent it.

### PINs

- A PIN campaign registers the key derived with scrypt (`N=2^15, r=8, p=1`, about 32 MiB, a few hundred ms on a phone). The link alone cannot sign.
- The PIN is meant to travel separately: the CSV export puts PINs in their own file.
- **A 6-digit PIN is not strong protection.** Anyone holding the link URL can brute-force the PIN offline against the on-chain public key (tens of CPU hours, less on a GPU). The PIN only keeps a leaked link from being drained immediately; the creator still has time to notice and revoke.

### Message cards

- Each link carries the campaign message encrypted with a key derived from **that link's secret** (`HMAC-SHA256(secret, "coo:card:v1|<campaignId>")`), encrypt-then-MAC, padded to the campaign's fixed card length.
- The chain sees neither the text nor its length; only the holder of the link (and the creator) can read it.
- A claim of a single-use link deletes its card from storage (the `Claimed` event still carries it); a shared link's one card stays until `Purge` (after close), and `RevokeLink` deletes a revoked link's card. None of this changes who can read it.
- The claim page shows only cards that authenticate, and cleans the text before display.
- The realm stores a card only if it is base64url text (`A–Z a–z 0–9 - _`) right-padded with `.`, the form the web app builds. Queries and events return cards, so they carry this plain text, never arbitrary bytes.

### Sealed amounts (lucky gifts)

- Each link's amount is registered as `seal = commit ‖ ciphertext`, both keyed from the link secret. Before a claim, `LinkJSON` reports amount `"0"` and only the seal.
- The salt comes from the link secret, so nobody without it can test guesses against the commitment.
- At claim time the recipient reveals `amount` and `salt`; the realm recomputes `SealCommit` and refuses a mismatch (`bad_signature`).
- What remains visible: the number of links, the pot, the amounts already claimed, and therefore the sum of what is left.

### Registration on chain

- Only the campaign creator can call `AddLinks` (1–200 links per call). The realm checks every public key and seal, the card length and format, the active-link limit (`≤ maxClaims`), and the per-bucket key limit (256 keys, revoked ones included) that keeps a creator from crowding one storage bucket.
- The creator pays the storage deposit of the cards and the pre-allocated claim records, so a claim never makes the keeper pay for the creator's data.

## Storing and handing out links

- **Browser cache.** Generated links are cached in plain text in the creator's `localStorage` (`coo:links:v1:<chainId>:<realm>:<id>`). Anyone with access to that browser profile, or any script running on the site, can read them. The CSP below narrows where an injected script could send them; it does not replace keeping script out.
- **Recovery.** If the cache is lost, signing the same message again derives indexes `0…linkCount+25` and matches them with the public keys on chain. Links made with legacy random keys (before deterministic derivation) cannot be recovered; their gifts come back when the creator closes the campaign.
- **Moving domains.** A new origin derives different links. Back up the links as CSV on the old origin before moving.
- **CSV and print.** Exported files hold live secrets. Treat them like cash: keep them off shared drives and chats, and delete them once the gifts are out. Send PIN files over a different channel than the links.
- **Do not post links publicly.** The first person to open a link takes the gift. Use a shared QR campaign for public distribution.

## Claiming

### What the signature binds

The link key signs:

```
coo:claim:v1|<chainId>|<realmPath>|<campaignId>|<recipient>|<keeper>
```

- **Chain, realm and campaign** are bound, so a signature cannot be replayed on another chain, deployment or campaign.
- **Recipient** is bound, so neither the keeper nor a man in the middle can redirect the gift.
- **Keeper** is bound, and for fixed and lucky links the realm requires that the signed keeper **is the account submitting the claim** (the transaction signer, or the calling realm). The claim fee (when the submitter holds the keeper role) and the card storage refund of a single-use claim go to that submitter, so copying a keeper's transaction from the mempool and submitting it first does not pay the copier: it is refused, and both always reach the keeper the link holder chose.
- For a self-claim the recipient signs with `keeper = recipient` and pays the gas. No claim fee is paid, since the recipient does not hold the keeper role; the fee stays with the campaign. The recipient receives the card storage refund.
- **Claim fees go only to keeper-role accounts.** A recipient holding many links could claim them in one multi-message transaction and keep fees above their gas, so the realm pays the fee only to accounts that governance or the admin granted the keeper role. A claim from any other account leaves the fee in the campaign's fee reserve: `Sweep` cannot take it, `IsSolvent` counts it, and `Close` refunds it to the creator.
- Fixed and lucky links are single use. The realm refuses gifts to its own address.

### On the claim page

- The page reads the secret from `#k=`, moves it to `sessionStorage` and removes it from the address bar and from the tab's history entry (`history.replaceState`). A reload in the same tab still works; closing the tab forgets it.
- The browser may already have saved the full URL, fragment included, in its global history (and synced it to other devices) before the page runs. The page cannot remove that copy.
- `Referrer-Policy: no-referrer` keeps the claim URL out of outgoing requests (the fragment is never sent anyway).
- **Adena mobile hand-off.** When the recipient fetches an address from the Adena app, the callback URL names the claim page only, never the link secret. The request id, purpose and fragment wait in `localStorage` for 30 minutes, and are deleted once answered, once that link's gift is claimed, or at the next app start after they expire; a returned `?response=` is accepted only if it matches that id, and the address it carries is used only after the recipient confirms it.

### Through the keeper

The keeper never holds link secrets and has no power over funds. Before it spends gas it checks, in order: the request format (including the recipient's bech32 checksum), its relay status (keeper role, gas price, balance) and the failure budget, the signature (locally), the PoW challenge, the campaign (its claim fee against `COO_MIN_CLAIM_FEE`; for a shared campaign, its hourly limit), and the link. It simulates every claim and broadcasts only claims that pass. See [interfaces.md](interfaces.md), "Claim processing order".

Regular links **do not require trusting the keeper**: if it is down, refuses a token, or misbehaves, the recipient claims with their own wallet.

### Shared QR

A shared QR's secret is public by design, so anyone can produce a valid signature. The protection moves to the gatekeeper:

- The realm accepts a shared claim only when submitted and signed for by the campaign's **gatekeeper**, which must still hold the keeper role. Submitting to the chain directly does not bypass the keeper's checks.
- Each address claims once (`HasClaimed`).
- The keeper requires a stateless, single-use **challenge** (HMAC with `COO_CHALLENGE_SECRET`, 5-minute expiry, optionally bound to the client IP), a **proof-of-work** bound to the recipient address (18 bits by default), a **per-IP limit** (3 claims per campaign per 24 h by default; IPv6 counted per /64 and per /48), and **Cloudflare Turnstile**, which is mandatory off the `dev` chain. The Turnstile token is bound to the challenge (its `cData` is the SHA-256 of the challenge), so one solved token cannot serve another claim.
- Bot checks run before any link or recipient lookup, so forged or replayed challenges cost no RPC calls.
- **The gatekeeper is trusted.** Because the secret is public, the gatekeeper's checks are the only gate: the realm cannot tell a real visitor from an address the gatekeeper made up. A compromised or dishonest gatekeeper key can pay gifts to addresses it controls, one per address, up to the hourly cap below.
- **Hourly cap.** The realm takes at most `sharedClaimsPerHour` claims per shared campaign (default 300; 1..10,000, set by the admin or governance with `SetSharedClaimsPerHour`) in a one-hour window that starts at the first claim after the previous window ended. Beyond it `Claim` fails with `rate_limited` (`this shared link took its N claims of the hour; try again after <unix>`), and the keeper refuses such claims early with `rate_limited` (HTTP 429). The cap bounds what a bad gatekeeper can pay out before the creator reacts.
- If a gatekeeper key leaks, the gatekeeper misbehaves or the keeper leaves, the creator pauses the campaign (`SetPaused`), moves it to another keeper (`SetGatekeeper`), or closes it.

## Managing links and campaigns

| Action | Who | Effect on security |
| ------ | --- | ------------------ |
| `RevokeLink` | creator | Kills a leaked or mistaken link before it is claimed; its card is deleted and the deposit refunded. Its claim fee comes back at close. |
| Replace shared QR | creator | Revokes the old QR and registers a new one in one transaction. |
| `SetPaused` | creator | Stops claims while the creator investigates. Works during a halt. |
| `Extend` | creator | Keeps a campaign alive (e.g. during a keeper outage or a halt). |
| `SetGatekeeper` | creator | Moves a shared QR to another keeper. |
| `Close` | **creator only** | Refunds unclaimed gifts and unpaid claim fees to the creator at any time. Works during a halt. |
| `Purge` | **creator only**, after close | Deletes link data and the remaining cards; the storage deposit goes to the creator. |

- **No one else can end a campaign.** Keepers, the admin and governance get `unauthorized` on `Close` and `Purge`. An expired campaign stays reserved for its creator until the creator closes or extends it.
- **Admin powers never reach campaign funds.** The admin and governance set creation permissions, fees, the claim fee, card size, the shared QR hourly limit, the keeper list and the halt; the admin alone sets the fee collector and sweeps. `Sweep` can move only what the realm holds **beyond** the open campaigns' reserves (gifts and unpaid claim fees). A new claim fee applies only to campaigns created afterwards, and `CreateCampaign` refuses a fee that changed since the creator read it.
- **The halt keeps every exit open.** It stops claims, link registration, top-ups and creation; Close, Purge, RevokeLink, Extend, SetPaused, SetGatekeeper and Sweep keep working.
- **Addresses are lowercase only.** The realm compares addresses as strings and refuses uppercase bech32, so one account cannot appear under two spellings.
- Calls that take no deposit never read attached coins, so the chain rejects such a transaction. Deposits must match exactly and come from a direct MsgCall (`payment` otherwise).

### Platform authority

The access realm (`r/<ns>/coo/access`) holds the platform's permissions. The admin is the root of trust; everyone else holds roles. Each role is granted and revoked by the admin or by the members of its grantor role, fixed at deployment. The `governance` role (3) holds the operators the admin appoints.

| Action | Admin | Governance |
| --- | --- | --- |
| Coo settings: creator allowlist, fees, claim fee, card size, shared QR hourly limit, halt, keeper URL list | yes | yes |
| `SetFeeCollector`, `Sweep` (move funds) | yes | no |
| Move the admin seat (`ProposeAdmin`) | yes | no |
| Grant or revoke the governance role | yes | no (a member can only step down: `RenounceRole`) |
| Grant or revoke the treasury manager role | yes | no |
| Grant or revoke the keeper role (its grantor is governance) | yes | yes |
| Create and rename roles | yes | no |

- **The admin seat lives in an `ownable.Ownable`** (`gno.land/p/nt/ownable/v0`). Its own `TransferOwnership` is not exposed: it moves the seat in one step and accepts any valid address, so a typo or an all-caps spelling would lose the seat for good. The seat moves only in two steps (`ProposeAdmin`, then `AcceptAdmin` signed by the candidate), and `DropOwnership` is not exposed either, because without an admin nobody could grant the roles only the admin grants.
- **Governance is a role the admin grants.** Its grantor is the admin alone and a role is never its own grantor, so governance members cannot add members to governance. A role's grantor is set once at deployment (`SetRoleGrantor` is not exposed by the realm), so no one can later make governance the grantor of the treasury manager role.
- **A leaked governance key cannot take over or take money.** It cannot move the admin seat, add governance members, grant the treasury manager role or redirect funds. The worst it can do is change settings, halt the realm and grant or revoke keepers, and the admin undoes all of it after `RevokeRole(3, key)`. The member can also step down itself with `RenounceRole`.
- **A leaked admin key is still total.** The admin can grant itself the treasury manager role and withdraw the treasury. Keep the admin on a multisig or a governance realm: hand it the seat with `ProposeAdmin(realm)` and `AcceptAdmin()` from that realm.
- **Every change emits an event** (`AdminProposed`, `AdminTransferred`, `RoleAdded`, `RoleGranted`, `RoleRevoked`), so a monitor can alert on any of them.

### Creator sign-in

The manage and print pages open only for the campaign creator, after the wallet signs a sign-in message (free, sends nothing) that lasts 24 hours. Creating a campaign from the same browser counts as signing in.

- It is an entrance, not access control: campaigns are public on chain, and every change is still a transaction the realm authorizes by its signer.
- Only the outcome (account, network, expiry) is stored, not the signature. Switching or disconnecting the account ends the session.
- The sign-in message is deliberately different from the link-key messages and says it does not unlock any gift link: a signature over a link-key message is a master key.

## Web app hardening

- **Content-Security-Policy** (built into `_headers`): scripts only from the site, no inline script and no inline style; requests only to the site, the configured RPC and keeper, and the read-only token logo list; no framing, `<base>`, forms or plugins. Claim pages (`/c/*`) get their own policy that also allows Cloudflare Turnstile's script, its iframe and the inline styles its widget uses (the app itself sets styles through the DOM, which a policy does not block). The app moves onto or off a claim page with a full page load, so create, manage and print pages, where link secrets are read from `localStorage`, never run under the claim policy or with a script a claim page loaded.
- **Turnstile in the page.** On a shared claim page whose keeper publishes a Turnstile site key, Cloudflare's script runs in the site's origin and could read that origin's storage, including the link cache of a creator who uses the same browser. It is loaded only there and only when needed. Creators who also claim shared QRs can keep their creator browser profile separate.
- **Keeper text.** Keeper errors are shown in the app's own words for known codes and a generic message otherwise; the keeper's own text appears only for `chain_error` and `unavailable`, on one line, cleaned of control and bidirectional characters and cut to 160 characters, so a keeper cannot put arbitrary instructions in the app's voice.
- **Gas price limit.** With `VITE_MAX_GAS_PRICE` (ugnot per 1000 gas), the app sends no wallet transaction while the chain's gas price is above it, so a misbehaving RPC node cannot have the wallet pay an inflated fee unnoticed. Deployable builds without it warn.
- **Headers**: `X-Frame-Options: DENY` (the app asks for link-key signatures and must never be framed), `nosniff`, `no-referrer`, HSTS (with `includeSubDomains` only when the operator sets `COO_HSTS_INCLUDE_SUBDOMAINS=true`: it covers every subdomain of the domain, which only the domain's owner can decide), a restrictive `Permissions-Policy`.
- Production builds ship no source maps, and refuse `COO_CSP=off` (a deployable build always has a policy; `report-only` remains for debugging). The dev wallet is excluded unless `VITE_DEV_WALLET=true`, which the build refuses on any chain other than `dev`.
- The build refuses to run without explicit chain, RPC and keeper settings, and the app refuses to create or top up if the realm address reported by the chain differs from the one derived from `VITE_REALM` (the GRC20 `Approve` spender).

## Keeper hardening

- Secrets (`COO_KEEPER_MNEMONIC`, `COO_CHALLENGE_SECRET`, `COO_TURNSTILE_SECRET`, `COO_ALERT_WEBHOOK_URL`) reach the keeper through its environment from a file only the keeper can read, never on the command line or in the repository.
- Off the `dev` chain the keeper refuses to start with: a public dev mnemonic, a challenge secret shorter than 32 bytes, shared QR without Turnstile, Turnstile without checkable site hostnames, a proxy-trusting setup that is reachable from outside without `COO_TRUSTED_PROXIES`, or shared QR without `COO_DATA_DIR`. A key without an explicit `COO_CHAIN_ID` is refused on any chain, and the keeper serves nothing until the realm confirms the chain id.
- It binds `127.0.0.1` behind an HTTPS reverse proxy in production; client IPs come only from trusted proxies.
- URLs in errors and logs are cut to scheme and host, since RPC, indexer and webhook URLs often carry tokens.
- Rate limits, stream limits, the balance gate and the on-chain failure budget bound what one client can make it spend. See [operations.md](operations.md).

## Known limitations

- **Links are bearer tokens.** Whoever opens a link first gets the gift. Interception before delivery cannot be detected by Coo.
- **Weak PINs.** A 6-digit PIN delays but does not stop an attacker who has the link.
- **One signature, many links.** A leaked v2 or v3 signature exposes that campaign's links; a leaked v1 signature exposes every v1 link of the account. Never sign a Coo link-key message on another site.
- **Plain-text cache.** Unclaimed secrets sit in the creator's `localStorage` and in exported files.
- **Browser history.** A claim URL can persist in the recipient's synced browser history.
- **Sealed sums are not verified on chain.** The realm cannot check that sealed amounts add up to the pot. If a creator seals more than the pot, later claimants receive `min(amount, remaining pot)` (`shortfall` in the event). The web app always splits the pot exactly.
- **Token issuers.** A GRC20 issuer that can move the realm's balance can leave token campaigns short. Close then refunds what the realm actually holds, first come first served.
- **Keeper drain through GRC20.** A first-time token holder costs the keeper a ≈2KB balance entry deposit (≈0.17 GNOT), which the recipient can recover. Operators should relay only scarce tokens (`COO_ASSET_ALLOWLIST`).
- **Gatekeeper trust.** A shared QR is only as safe as its gatekeeper: a compromised or dishonest one can pay gifts to addresses it controls, up to `sharedClaimsPerHour` claims an hour, until the creator pauses or moves the campaign.
- **Restricted denoms.** On chains where ugnot is restricted, storage refunds are withheld: a claim's signer gets no card refund and a creator's Purge gets nothing back. Keepers then earn only the claim fee.

## Checklists

**Creators**

- Sign link-key messages only on the site named in the message.
- Use PINs for valuable gifts and send them over a separate channel.
- Keep CSV exports private and delete them after use; revoke any link you think leaked.
- Close your campaign when it is done: unclaimed gifts and unpaid claim fees are refunded only when you close it.
- Watch the claims of a shared QR; if they look wrong, pause it (`SetPaused`) and move it to another keeper (`SetGatekeeper`).

**Recipients**

- Claim promptly; a link others have seen may be taken first.
- Claim in a private window on shared devices.

**Operators**

- Set `VITE_SITE_ORIGIN` to the canonical domain.
- Run the keeper with `COO_DATA_DIR`, Turnstile, trusted proxies and secrets only the keeper can read ([operations.md](operations.md)).
- Restrict relayed tokens with `COO_ASSET_ALLOWLIST`; watch `COO_MIN_BALANCE` alerts.
- Keep the keeper role on the keeper's account: without the role its claims pay it no fee and it cannot gatekeep shared QRs, so the keeper relays no claims until the role is back, and alerts.
- Grant `treasury_manager` to a key other than the admin's, and guard the admin key.
