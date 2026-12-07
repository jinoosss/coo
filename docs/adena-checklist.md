# Adena manual test checklist

**English** | [한국어](adena-checklist.ko.md)

The automated tests (`make e2e`, vitest) run with the dev wallet (mnemonic signing). The Adena extension cannot be automated, so before a release a person checks the items below by hand. Write down a result for each item (OK / failed + a note).

## Setup

- [ ] Install the latest Adena in Chrome and create a test account. Do not use your main account.
- [ ] Locally, start `make chain`, `make bootstrap`, `make keeper` and `make web`. Send GNOT to the Adena account address.
  - To send: `gnokey maketx send -send 100000000ugnot -to <adena address> … alice`
- [ ] Locally, let the Adena account create campaigns. Pick one of:
  - Add the Adena address to the creator allowlist (`AddCreator`).
  - Use `SetOpenCreation true` so anyone can create.
- [ ] On a testnet, use a web build with `VITE_CHAIN_ID` and `VITE_RPC_URL` set to that chain.

## Connect

- [ ] Click `Connect wallet` → `Adena`: a connection approval popup appears, and after approval the address is shown.
- [ ] If Adena is on another network, a network switch request appears. For a custom network, an add-network request appears first.
- [ ] After a reload, the wallet reconnects.
- [ ] Switch to another account in Adena: the wallet address at the top changes without a reload. Switching networks is followed by the app too (on another chain, an "Adena is on …" error appears right before signing).
- [ ] Reject the connection popup: the app shows an error message and does not freeze.

## Create (transaction signing)

- [ ] Create a **GNOT · Same gift** campaign.
  - Check that the send amount in the Adena popup matches "You deposit" on screen.
  - Check that the fee in the popup is not a fixed 1 GNOT but about gas price × gasWanted × 1.2 (on gnodev, 50M gas is about 0.06 GNOT).
  - After approval, check that you land on that campaign's manage page (`/campaigns/<id>/manage`) and that it opens right away without sign-in (signing the create tx stands in for sign-in).
- [ ] Create a **GRC20 · Lucky gifts** campaign.
  - Check that one popup shows two messages (`Approve`, `CreateCampaign`).
  - After approval, check that the token balance dropped by the pot.
  - On the dev chain the test token is `gno.land/r/demo/defi/foo20.FOO`; call `Faucet` first to get some.
- [ ] Create a **Shared QR** campaign. Check that the notice shows the keeper address and the hourly claim limit, and that a large campaign (e.g. 1,000 gifts) still takes a single `CreateCampaign` popup.
- [ ] Check that the deposit summary shows the claim fee per gift and its total, and that the Adena send amount includes it.
- [ ] Create a campaign with the PIN option on.
- [ ] Reject in the popup: the "Request rejected in Adena." message appears and the state does not change.

## Creator sign-in

- [ ] Open the manage page in another tab or after a reload: a "Confirm it's you" signing request appears (not a transaction, no fee), and after signing the manage page opens.
- [ ] Open the manage page (`/manage`) and the print page (`/print`) with an account that is not the creator: both are blocked and only a link to the public page is shown.
- [ ] After sign-in, switch to another account in Adena: the session ends and the manage page is blocked again.
- [ ] The public page (`/campaigns/<id>`) shows no recipient addresses, and only the creator account sees the link to the manage page.

## Link keys (SignArbitrary)

- [ ] The first click on `Generate & register` opens a **signing request** popup (not a transaction).
  - For a newly created campaign, check that the first line of the message is `Coo link keys v2`, that `campaign:` is that campaign's number, and that `nonce:` is 32 hex characters. (Older campaigns without the `k2` option show `Coo link keys v1`.)
  - Check that `site:` matches the web address you opened, and that chain/realm/account are correct.
  - Check that the "Sign only on …" warning is shown.
- [ ] After signing, the links are generated, and then the `AddLinks` transaction popup appears.
- [ ] **Determinism check**:
  - Open the dashboard in an incognito window or another browser profile with the same Adena account.
  - Click `Recover links from wallet` and sign.
  - Compare that **the same link URLs and PINs** as in the original window are recovered.
  - If they differ, it is a release blocker. It means Adena signatures are not deterministic.
- [ ] In the same tab and the same campaign, the second and later generations run without a signing popup (session cache). Another campaign asks for a signature once more (v2).
- [ ] Open the manage page with the creator account, then switch to another account in Adena. The manage page is blocked and a screen asks you to sign in again with the creator wallet. A `Generate & register` clicked during the switch either gets no signature, or cannot verify the signature it got as the creator's, and creates no links.
- [ ] If the browser still holds unregistered links made with another account's key (e.g. generated after switching accounts in an older version), `Register them now` drops those links instead of registering them and says so.
- [ ] If a Ledger account is available, repeat the same determinism check.

## Dashboard actions

- [ ] Check that Pause/Resume, Extend and Add gifts (both GNOT and GRC20) each finish with a single popup. GRC20 Add gifts has two messages, Approve and TopUp.
- [ ] Click Revoke: the link changes to `revoked`. Opening that link shows "This link was cancelled".
- [ ] Click `Replace QR` on a Shared QR: one popup holds RevokeLink and AddLinks. Afterwards the old QR shows as cancelled.
- [ ] Click Close & refund: one popup (a few for large campaigns) holds both the `Close` and `Purge` messages. Check that the popup's gasWanted is not the old fixed value (40M + 250M × pages) but a value that fits the campaign size (about 30M for a 10-link campaign). After approval, the remaining gifts, the unpaid claim fees and the storage deposit refund show up in the Adena balance.
- [ ] Open an expired campaign on the public page with an Adena account that is not the creator. There is no close button, only a notice that the creator must close it. With the creator account, click Close & refund on the manage page.
- [ ] If you reject a popup or a tx fails during Close & refund, reopening lets you finish the remaining Purge with `Reclaim storage deposit`.

## Receiving side

- [ ] On mobile (a real phone), open a link and claim by entering only an address, without a wallet.
- [ ] In the Adena mobile in-app browser, `fill it from` → connecting Adena fills in the address.
- [ ] In a phone browser (with the Adena app installed), click `Get my address from Adena`. After approving in the app, you return to the link and an "Adena shared this address" confirmation appears; the recipient field is filled only after you click `Use this address`. Check that the callback in the address bar the app opened has no `#k=` (the link secret).
- [ ] Open a link prefixed with a `?response=…` made by someone else: no address is suggested.
- [ ] On a phone, tap receive directly with the Adena app (self-claim): the app shows gasWanted together with the fee; check that the fee is computed from that same gasWanted.
- [ ] Click `Claim with my own wallet` (self-claim): the Adena popup appears. Check that gasWanted is not a fixed 25M/35M but the simulated value plus a margin (about 30M for a fixed ugnot gift). After the claim, you receive the gift; you paid the gas, and no claim fee or storage refund comes with it. The amount on the done screen matches the chain record (the claim result).
- [ ] On a PIN link, a wrong PIN gives an error, and the right PIN lets the claim go through.
- [ ] Opening a Lucky gifts link shows the amount before the claim, and the amount received after the claim equals that value.
  - The same link's `LinkJSON` (gnoweb or qeval) shows `amount` as `"0"` before the claim, with only `sealed` visible.
  - The creator's dashboard shows the per-link amount in the GIFT column. Opening the same dashboard with another account shows only "sealed amounts".
- [ ] Claim a Shared QR twice with the same address: the second time shows "already claimed".

## Notifications

- [ ] On the dashboard, click `Notify me of claims` and allow browser notifications.
- [ ] With the tab in the background, claim from another device. Check that an OS notification and a toast appear.
