# Test deployment

**English** | [한국어](deploy-test.ko.md)

This guide covers deployments for testing: a local gnodev, the shared gnoswap dev network (`dev.gnoswap`), and web previews. They use relaxed settings that make testing easy (open CORS, no captcha, a keeper reachable from the LAN). **Every setting marked "test only" below is unsafe for real users.** For a deployment that real users reach, follow the [production deployment guide](deploy.md) instead; package layout, permissions and the deploy scripts are described there too.

## Test only vs production

| Setting | Test (this guide) | Production ([deploy.md](deploy.md)) |
| ------- | ----------------- | ----------------------------------- |
| Keeper address | `COO_KEEPER_ADDR=:8095` (every interface, so phones on the LAN can claim) | `127.0.0.1:<port>` behind a reverse proxy or tunnel that serves HTTPS |
| Client IPs | direct connections, no proxy | `COO_TRUST_PROXY=true` + `COO_TRUSTED_PROXIES` (or `COO_CLIENT_IP_HEADER`) |
| CORS | `COO_CORS_ORIGINS=*` (with Turnstile on, set `COO_TURNSTILE_HOSTNAMES` too: off the `dev` chain the keeper refuses `*` without it) | the web app's https origin(s) only |
| Shared QR captcha | none on `dev`; `COO_SHARED_ALLOW_NO_CAPTCHA=true` on dev.gnoswap | Turnstile required |
| Keeper state | in memory (no `COO_DATA_DIR`): limits and used challenges reset on restart | `COO_DATA_DIR` set |
| Challenge secret | random at each start | from `COO_DATA_DIR`, or 32+ bytes in the secrets file |
| Secrets | `config/dev-gnoswap.env.local` on your machine | a secrets file on the host, readable only by the keeper (`0600` or `0640`), loaded with systemd `EnvironmentFile` |
| Keys | dev keys on `dev`; your own fresh keys elsewhere | your own keys |
| Profile | `config/dev-gnoswap.env` (laptop only) | a public settings file on the host (plain `KEY=VALUE`, no secrets) |

The keeper's startup checks (Turnstile and its site hosts, dev mnemonics, trusted proxies, challenge secret length) are skipped only on the chain id `dev`. dev.gnoswap is not `dev`, so they apply there too: the laptop profile passes them because it does not trust any proxy, and a `COO_CHALLENGE_SECRET` you set must be at least 32 bytes.

## Local gnodev (chain id `dev`)

```bash
make chain        # gnodev: RPC 127.0.0.1:26657, gnoweb 127.0.0.1:8898
make bootstrap    # once per fresh chain: allowlist alice, register the dev keeper
make keeper       # keeper on :8095 (every interface; test only)
make web          # web at http://localhost:5175
make smoke        # gnokey-only on-chain smoke test (fresh chain)
make e2e          # e2e against the running chain and keeper
```

- The chain, its accounts and their mnemonics (`config/dev-accounts.json`) are public test fixtures. gnodev forgets everything when it stops.
- `make keeper` listens on every interface on purpose: a phone on the same Wi-Fi can open `http://<this machine's LAN address>:8095` links. Do not run it on a network you do not trust.
- The dev scripts (`dev-chain.sh`, `bootstrap.sh`, `smoke.sh`, all through `scripts/lib.sh`) sign with the public dev keys. They read `CHAIN_ID` and `RPC_URL` like the deploy scripts, so they refuse to run unless `CHAIN_ID` is `dev` (or unset) and `RPC_URL` is a loopback address (`127.x`, `localhost`, `[::1]`). A shell that still exports deployment values for a real network therefore cannot make them sign there. `COO_DEV_ALLOW_REMOTE=1` lifts the check for a deliberate exception.
- Another port: `RPC_PORT=36657 WEB_PORT=38898 NO_WATCH=1 scripts/dev-chain.sh`, then `RPC_URL=http://127.0.0.1:36657 scripts/bootstrap.sh`.

### Trying the deploy scripts on gnodev

`make chain` loads the repository paths (`jinoosss`) itself. To rehearse a namespaced deploy, use the dev keys that `make bootstrap` recovered into `.data/gnokey` (allowed because the chain id is `dev`):

```bash
scripts/deploy.sh rehearsal --chain-id dev --remote http://127.0.0.1:26657 \
  --key platform --home .data/gnokey --password-stdin --yes --closed-creation <<<""
scripts/deploy.sh rehearsal --configure-only --fees 1000,10 --chain-id dev \
  --remote http://127.0.0.1:26657 --key platform --home .data/gnokey --password-stdin --yes <<<""
scripts/register-keeper.sh rehearsal --keeper g1umae3nc8r70qgvu9s4f2p7uexezhpxqtmfsxnx \
  --url http://127.0.0.1:8095 --chain-id dev --remote http://127.0.0.1:26657 \
  --key platform --home .data/gnokey --password-stdin --yes <<<""
```

The dev keys have an empty password, hence `<<<""`. On any other chain id the scripts refuse these keys.

## dev.gnoswap (shared dev network)

The chain is the shared gnoswap dev network; the keeper and the web app run on your machine.

- RPC: `https://dev.rpc.gnoswap.io` (chain id `dev.gnoswap`). gno's RPC client adds `:443` to https URLs; older gnokey builds want `-remote https://dev.rpc.gnoswap.io:443`.
- tx-indexer: `https://dev.indexer.gnoswap.io/graphql/query`. The keeper reads events there (`COO_INDEX_SOURCE=txindexer`); qeval reads and claims still use the RPC.
- Gas price (`auth/gasprice` 1ugnot/1000gas) and storage price (100ugnot/byte) match gnodev.
- No namespace checks (`r/sys/names`): anyone can deploy under any namespace, and whoever deploys first owns the path. `deploy.sh` checks afterwards that `access.Admin()` is your key.
- It is a shared network: **never** use the keys in `config/dev-accounts.json` there (the scripts and the keeper refuse them). Use fresh keys of your own.

### Deploy and register (once)

Put `DEPLOY_KEY` (and optionally `NAMESPACE`, `KEEPER`, `KEEPER_URL`, settings) in `config/deploy.local.env`, or pass them on the make command line:

```bash
make deploy-gnoswap DEPLOY_KEY=mykey NAMESPACE=jinoosss/rc2                  # dry run
make deploy-gnoswap DEPLOY_KEY=mykey NAMESPACE=jinoosss/rc2 BROADCAST=1      # deploy (type the chain id)
make register-keeper-gnoswap DEPLOY_KEY=mykey NAMESPACE=jinoosss/rc2 \
  KEEPER=g1keeper… KEEPER_URL=http://<your LAN address>:8095 BROADCAST=1
```

The same pre-checks, ordered settings, `--configure-only` and read-back checks as in production apply (see [deploy.md](deploy.md), sections 2 and 3). Cost: about 29 GNOT for the eight packages.

### Keeper and web on your machine

```bash
cp config/dev-gnoswap.env.local.example config/dev-gnoswap.env.local   # once; set COO_KEEPER_MNEMONIC (quoted)
make keeper-gnoswap NAMESPACE=jinoosss/rc2   # keeper on :8095 (every interface; test only)
make web-gnoswap NAMESPACE=jinoosss/rc2      # web at http://localhost:5175
```

- `config/dev-gnoswap.env` is the laptop profile. Its test-only lines are marked: `COO_KEEPER_ADDR=:8095`, `COO_CORS_ORIGINS=*`, `COO_SHARED_ALLOW_NO_CAPTCHA=true`. It is for a keeper on your machine, never a server; server settings are kept with the deployment, not in this repository.
- `scripts/keeper-gnoswap.sh` parses the profile and `config/dev-gnoswap.env.local` as `KEY=VALUE` lines (only `COO_*` keys; quote values with spaces, single-quote values with `$`, `&` and the like); nothing in them is executed. Values in the files win over the environment, and `.env.local` wins over the profile.
- It refuses to start if the mnemonic is empty or is a dev-accounts key.
- Before real users scan a shared QR code, set `COO_TURNSTILE_SECRET` and `COO_TURNSTILE_SITEKEY` in `.env.local` and drop `COO_SHARED_ALLOW_NO_CAPTCHA`, or move to a production setup. With Turnstile on, the keeper does not start with the profile's `COO_CORS_ORIGINS=*` unless `COO_TURNSTILE_HOSTNAMES` lists the web app's host(s) (or `COO_CORS_ORIGINS` lists its origins).
- The keeper pays the gas of every claim and gets each campaign's claim fee back only while its account holds the keeper role (registering it grants the role; the keeper warns at startup without it): give it a few GNOT. First-time GRC20 recipients cost it ≈0.17 GNOT each, and they get that deposit back by emptying their balance, so claims to fresh addresses can pull GNOT out of it (see [Keeper economics](deploy.md#keeper-economics)).
- `curl http://127.0.0.1:8095/healthz`: `indexedHeight` should keep increasing.

## Web previews

The web app is a static build deployed with wrangler ([deploy.md](deploy.md), section 5). A test deployment uses a Worker of its own (a copy of `web/wrangler.jsonc` with its own `name`), and `npx wrangler preview` uploads a preview version with its own address (it needs the `previews` block of `web/wrangler.jsonc`).

- Preview and test builds point at a test chain and a test keeper (`VITE_CHAIN_ID`, `VITE_RPC_URL`, `VITE_REALM`, `VITE_KEEPER_URL` build variables). Never give a preview the production keeper's URL with relaxed CORS: the production keeper lists only the production origins, so claims from a preview fail there, as they should.
- A test keeper that must answer preview origins (which change per build) uses `COO_CORS_ORIGINS=*`: test only.
- `VITE_DEV_WALLET=true` bundles the public dev wallets; use it only for builds against the `dev` chain, never on a hosted preview of a shared network.
