#!/usr/bin/env bash
# Starts gnodev with the Coo realm and premined dev accounts.
# RPC 26657 / gnoweb 8898 (does not clash with other local gnodev instances).
source "$(dirname "$0")/lib.sh"

RPC_PORT="${RPC_PORT:-26657}"
WEB_PORT="${WEB_PORT:-8898}"
PREMINE="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["premineUgnot"])' "$ACCOUNTS_FILE")ugnot"
ADDRS="$(python3 -c 'import json,sys; print(" ".join(v["address"] for v in json.load(open(sys.argv[1]))["accounts"].values()))' "$ACCOUNTS_FILE")"

flags=(-chain-id "$CHAIN_ID" -empty-blocks -empty-blocks-interval 1
  -node-rpc-listener "127.0.0.1:$RPC_PORT" -web-listener "127.0.0.1:$WEB_PORT"
  -deploy-key "$(addr_of platform)"
  # The GRC20 used by the e2e tests and the UI examples, and bptree (imported
  # by namespaced deploys); preloaded so a lazy load
  # (which reloads the node) never lands in the middle of a run.
  -paths "${PRELOAD:-gno.land/r/demo/defi/foo20,gno.land/p/nt/bptree/v0}")
for a in $ADDRS; do flags+=(-add-account "$a=$PREMINE"); done
[[ "${NO_WATCH:-0}" == "1" ]] && flags+=(-no-watch)

cd "$COO_ROOT/contracts"
exec gnodev local "${flags[@]}" "$@"
