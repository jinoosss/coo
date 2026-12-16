#!/usr/bin/env bash
# Shared helpers for the Coo dev scripts (bootstrap / smoke).
# Requires: gnokey (in PATH or ~/go/bin), curl, python3.
set -euo pipefail

export PATH="$HOME/go/bin:$PATH"

COO_SCRIPTS="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
COO_ROOT="$(cd "$COO_SCRIPTS/.." && pwd)"

RPC_URL="${RPC_URL:-http://127.0.0.1:26657}"
CHAIN_ID="${CHAIN_ID:-dev}"

log() { printf '\033[1;35m[coo]\033[0m %s\n' "$*" >&2; }

# These scripts sign with the public config/dev-accounts.json keys. CHAIN_ID
# and RPC_URL are also deployment settings, so a shell that still exports
# them for a real network must not point the dev scripts at it: only a local
# gnodev (chain id "dev" on a loopback RPC) is accepted, unless
# COO_DEV_ALLOW_REMOTE=1 says this is deliberate.
rpc_host() { # <url> -> host, without scheme, port or path
  local h="${1#*://}"
  h="${h%%/*}"
  if [[ "$h" == \[* ]]; then h="${h%%]*}]"; else h="${h%%:*}"; fi
  echo "$h"
}
if [[ "${COO_DEV_ALLOW_REMOTE:-0}" == 1 ]]; then
  log "COO_DEV_ALLOW_REMOTE=1: running against chain $CHAIN_ID at $RPC_URL with the public dev keys"
else
  if [[ "$CHAIN_ID" != dev ]]; then
    log "CHAIN_ID is '$CHAIN_ID': the dev scripts sign with public keys and only run on a local gnodev (chain id dev)."
    log "Unset CHAIN_ID (and RPC_URL), or set COO_DEV_ALLOW_REMOTE=1 if this is deliberate."
    exit 2
  fi
  case "$(rpc_host "$RPC_URL")" in
  127.* | localhost | "[::1]") ;;
  *)
    log "RPC_URL $RPC_URL is not a loopback address: the dev scripts only run on a local gnodev."
    log "Unset RPC_URL (default http://127.0.0.1:26657), or set COO_DEV_ALLOW_REMOTE=1 if this is deliberate."
    exit 2
    ;;
  esac
fi
# The dev scripts import the public config/dev-accounts.json keys into their
# own home. It is deliberately not GNOKEY_HOME (the deploy setting), so an
# exported GNOKEY_HOME pointing at real keys never receives the dev keys.
GNOKEY_HOME="${COO_DEV_GNOKEY_HOME:-$COO_ROOT/.data/gnokey}"
ACCOUNTS_FILE="${ACCOUNTS_FILE:-$COO_ROOT/config/dev-accounts.json}"
GAS_FEE="${GAS_FEE:-1000000ugnot}"
GAS_WANTED="${GAS_WANTED:-100000000}"

# The realm the contracts declare (scripts/paths.sh): make chain loads them as written.
COO="$("$COO_SCRIPTS/paths.sh" realm)"
# shellcheck disable=SC2034 # used by the scripts that source this file
ACCESS="$COO/access"

# gnokey -remote, as in deploy-common.sh: http:// is dropped (host:port),
# https:// stays, with :443 added when no port is given.
REMOTE="${RPC_URL%/}"
REMOTE="${REMOTE#http://}"
if [[ "$REMOTE" == https://* ]]; then
  _host="${REMOTE#https://}"
  _host="${_host%%/*}"
  [[ "$_host" == *:* ]] || REMOTE="https://$_host:443${REMOTE#https://"$_host"}"
  unset _host
fi

account_field() { # <name> <field>
  python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["accounts"][sys.argv[2]][sys.argv[3]])' \
    "$ACCOUNTS_FILE" "$1" "$2"
}

addr_of() { account_field "$1" address; }

# ensure_keys recovers the dev accounts into the project-local keybase.
ensure_keys() {
  mkdir -p "$GNOKEY_HOME"
  local name existing
  existing="$(gnokey list -home "$GNOKEY_HOME" 2>/dev/null || true)"
  for name in platform alice keeper bob; do
    if [[ "$existing" == *". $name (local)"* ]]; then
      continue
    fi
    printf '%s\n\n\n' "$(account_field "$name" mnemonic)" |
      gnokey add "$name" -recover -insecure-password-stdin -home "$GNOKEY_HOME" -quiet >/dev/null 2>&1
    log "recovered key $name ($(addr_of "$name"))"
  done
}

wait_rpc() {
  local _
  for _ in $(seq 1 60); do
    curl -sf "$RPC_URL/status" >/dev/null 2>&1 && return 0
    sleep 1
  done
  log "RPC $RPC_URL not reachable"
  return 1
}

# qeval <expr> -> prints the decoded result (strings unquoted, others raw).
qeval() {
  local out
  out="$(gnokey query vm/qeval --data "$1" -remote "$REMOTE" 2>&1)" || {
    echo "$out" >&2
    return 1
  }
  python3 - "$out" <<'PY'
import sys, re, json
out = sys.argv[1]
m = re.search(r'^data: \((.*) ([A-Za-z0-9_.]+)\)\s*$', out, re.S | re.M)
if not m:
    print(out); sys.exit(0)
val, typ = m.group(1), m.group(2)
if typ == "string" or typ.endswith("address"):
    print(json.loads(val))
else:
    print(val)
PY
}

# call <key> <func> [--send <coins>] [args...] — MsgCall on the Coo realm
# (or on CALL_PKG when set).
call() {
  local key="$1" fn="$2"
  shift 2
  local send=()
  if [[ "${1:-}" == "--send" ]]; then
    send=(-send "$2")
    shift 2
  fi
  local args=() a out
  for a in "$@"; do args+=(-args "$a"); done
  if ! out="$(echo "" | gnokey maketx call -pkgpath "${CALL_PKG:-$COO}" -func "$fn" "${args[@]+"${args[@]}"}" "${send[@]+"${send[@]}"}" \
    -gas-fee "$GAS_FEE" -gas-wanted "$GAS_WANTED" -chainid "$CHAIN_ID" -remote "$REMOTE" \
    -insecure-password-stdin -quiet -home "$GNOKEY_HOME" "$key" 2>&1)"; then
    log "FAILED $key -> $fn"
    echo "$out" >&2
    return 1
  fi
  log "$key -> ${CALL_PKG:-$COO}.$fn ok"
  # shellcheck disable=SC2034 # for the calling script
  LAST_TX_OUTPUT="$out"
}

json_get() { # <json> <python expr on d>
  python3 -c 'import sys,json; d=json.loads(sys.argv[1]); print(eval(sys.argv[2]))' "$1" "$2"
}

# bank_ugnot <addr> prints the ugnot balance as an integer.
bank_ugnot() {
  gnokey query "bank/balances/$1" -remote "$REMOTE" 2>/dev/null |
    sed -n 's/^data: "\(.*\)"$/\1/p' | python3 -c 'import sys,re; m=re.search(r"(\d+)ugnot", sys.stdin.read()); print(m.group(1) if m else 0)'
}

# block_time prints the latest block time (unix seconds).
block_time() {
  curl -sf "$RPC_URL/status" | python3 -c '
import sys, json, datetime
t = json.load(sys.stdin)["result"]["sync_info"]["latest_block_time"].rstrip("Z")
if "." in t:
    base, frac = t.split("."); t = base + "." + frac[:6]
fmt = "%Y-%m-%dT%H:%M:%S.%f" if "." in t else "%Y-%m-%dT%H:%M:%S"
print(int(datetime.datetime.strptime(t, fmt).replace(tzinfo=datetime.timezone.utc).timestamp()))'
}
