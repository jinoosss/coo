#!/usr/bin/env bash
# Runs the keeper locally against the shared gnoswap dev network
# (make keeper-gnoswap). Loads config/dev-gnoswap.env, then the gitignored
# config/dev-gnoswap.env.local with the secrets (COO_KEEPER_MNEMONIC …).
# A value in those files wins over the same variable in the environment, and
# .env.local wins over the profile. The files are parsed, not sourced: only
# COO_* keys, values assigned as written (scripts/env-file.sh).
set -euo pipefail
export PATH="$HOME/go/bin:$PATH"

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=env-file.sh
source "$ROOT/scripts/env-file.sh"
PROFILE="${PROFILE:-$ROOT/config/dev-gnoswap.env}"
SECRETS="${SECRETS:-$ROOT/config/dev-gnoswap.env.local}"

if [[ ! -f "$SECRETS" ]]; then
  echo "missing $SECRETS: copy config/dev-gnoswap.env.local.example and set COO_KEEPER_MNEMONIC" >&2
  exit 1
fi
for f in "$PROFILE" "$SECRETS"; do
  read_env_file "$f" '^COO_[A-Z0-9_]+$'
  for ((i = 0; i < ${#ENV_KEYS[@]}; i++)); do
    export "${ENV_KEYS[$i]}=${ENV_VALS[$i]}"
  done
done

if [[ -z "${COO_KEEPER_MNEMONIC:-}" ]]; then
  echo "COO_KEEPER_MNEMONIC is empty in $SECRETS (a funded key of your own on ${COO_CHAIN_ID:-?})" >&2
  exit 1
fi
# The dev accounts' mnemonics are public: never put funds behind them on a
# shared network.
if python3 - "$ROOT/config/dev-accounts.json" <<'PY'
import json, os, sys
m = " ".join(os.environ["COO_KEEPER_MNEMONIC"].split())
accounts = json.load(open(sys.argv[1]))["accounts"].values()
sys.exit(0 if any(" ".join(a["mnemonic"].split()) == m for a in accounts) else 1)
PY
then
  echo "COO_KEEPER_MNEMONIC is a config/dev-accounts.json key (public); use a private key on $COO_CHAIN_ID" >&2
  exit 1
fi

echo "keeper: chain $COO_CHAIN_ID via $COO_RPC_URL, events from ${COO_INDEX_SOURCE:-rpc} ${COO_TX_INDEXER_URL:-}" >&2
cd "$ROOT/keeper"
exec go run ./cmd/coo-keeper
