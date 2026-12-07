#!/usr/bin/env bash
# Shared by deploy.sh and register-keeper.sh: config files, namespace and
# network flags, gnokey wrapper. Source it after `set -euo pipefail`.
#
# Settings come from, lowest to highest precedence:
#   config/deploy.env          committed defaults (no secrets)
#   config/deploy.local.env    your values (gitignored; *.local.* is ignored),
#                              or the file given by --config / DEPLOY_CONFIG
#   the shell environment      (non-empty values)
#   command-line flags
export PATH="$HOME/go/bin:$PATH"

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# Package paths in this repo; deployments rewrite them to the namespace.
SRC_NAMESPACE="jinoosss"

# Keys a config file may set (also read from the environment).
DEPLOY_VARS=(NAMESPACE CHAIN_ID RPC_URL DEPLOY_KEY GNOKEY_HOME PASSWORD_STDIN GAS_FEE
  MAX_DEPOSIT ADDPKG_GAS CALL_GAS CREATORS OPEN_CREATION CAMPAIGN_FEE LINK_FEE CARD_LEN CLAIM_FEE SHARED_CLAIMS_PER_HOUR
  KEEPER KEEPER_URL)

usage_common() {
  cat <<'TXT'
  namespace            gno.land/{p,r}/<namespace>/… (default: jinoosss; e.g. jinoosss/rc2, nym-pigeon999/rc0) (env NAMESPACE)
  --config FILE        settings file instead of config/deploy.local.env (env DEPLOY_CONFIG)
  --chain-id ID        chain id                         (env CHAIN_ID)
  --remote URL         RPC: https://host, http://host:port or host:port (env RPC_URL)
  --key NAME           gnokey key that signs (the admin)  (env DEPLOY_KEY)
  --home DIR           gnokey home                       (env GNOKEY_HOME)
  --password-stdin     read the key password from stdin instead of asking on the terminal (env PASSWORD_STDIN=1)
  --gas-fee COINS      default 1000000ugnot               (env GAS_FEE)
  --dry-run            simulate only (nothing is broadcast)
  --yes                do not ask to confirm a broadcast
TXT
}

# shellcheck source=env-file.sh
source "$(dirname "${BASH_SOURCE[0]}")/env-file.sh"

# load_config_file FILE: KEY=VALUE lines (# comments, optional quotes) with
# the keys of DEPLOY_VARS. A key already set (non-empty) in the shell
# environment is kept. Values are only assigned, never run (env-file.sh).
load_config_file() {
  local f="$1" i k
  read_env_file "$f" "^($(IFS='|'; echo "${DEPLOY_VARS[*]}"))\$"
  for ((i = 0; i < ${#ENV_KEYS[@]}; i++)); do
    k="${ENV_KEYS[$i]}"
    [[ " $FROM_ENV " == *" $k "* ]] && continue
    printf -v "$k" '%s' "${ENV_VALS[$i]}"
  done
  echo "config: ${f#"$ROOT"/}" >&2
}

# load_config "$@": the committed defaults, then --config FILE (or
# DEPLOY_CONFIG, or config/deploy.local.env when present).
load_config() {
  local cfg="${DEPLOY_CONFIG:-}"
  while [[ $# -gt 0 ]]; do
    if [[ "$1" == --config ]]; then cfg="${2:?--config needs a file}"; shift 2; else shift; fi
  done
  [[ -f "$ROOT/config/deploy.env" ]] && load_config_file "$ROOT/config/deploy.env"
  if [[ -n "$cfg" ]]; then
    load_config_file "$cfg"
  elif [[ -f "$ROOT/config/deploy.local.env" ]]; then
    load_config_file "$ROOT/config/deploy.local.env"
  fi
  return 0
}

# Keys set (non-empty) in the shell environment win over the config files.
FROM_ENV=""
for _v in "${DEPLOY_VARS[@]}"; do [[ -n "${!_v:-}" ]] && FROM_ENV+="$_v "; done
unset _v
DRY=0
YES=0
REST=()

# Flags of the calling script that take a value (set before parse_common),
# so that `--closed-creation <namespace>` keeps the namespace.
VALUE_FLAGS="${VALUE_FLAGS:-}"

# parse_common "$@": consumes the common flags; the rest go to REST.
parse_common() {
  local a
  # --help before anything else: a broken config file must not hide it.
  for a in "$@"; do
    case "$a" in -h | --help) usage; exit 0 ;; esac
  done
  load_config "$@"
  NAMESPACE="${NAMESPACE:-}"
  CHAIN_ID="${CHAIN_ID:-}"
  RPC_URL="${RPC_URL:-}"
  DEPLOY_KEY="${DEPLOY_KEY:-}"
  GNOKEY_HOME="${GNOKEY_HOME:-}"
  PASSWORD_STDIN="${PASSWORD_STDIN:-0}"
  GAS_FEE="${GAS_FEE:-1000000ugnot}"
  local ns_arg=""
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --config) shift 2 ;;
      --chain-id) CHAIN_ID="${2:?--chain-id needs a value}"; shift 2 ;;
      --remote) RPC_URL="${2:?--remote needs a value}"; shift 2 ;;
      --key) DEPLOY_KEY="${2:?--key needs a value}"; shift 2 ;;
      --home) GNOKEY_HOME="${2:?--home needs a value}"; shift 2 ;;
      --gas-fee) GAS_FEE="${2:?--gas-fee needs a value}"; shift 2 ;;
      --password-stdin) PASSWORD_STDIN=1; shift ;;
      --dry-run) DRY=1; shift ;;
      --yes) YES=1; shift ;;
      --*)
        REST+=("$1")
        if [[ " $VALUE_FLAGS " == *" $1 "* ]]; then
          [[ $# -gt 1 ]] || die "$1 needs a value"
          REST+=("$2")
          shift
        fi
        shift
        ;;
      *)
        if [[ -z "$ns_arg" ]]; then ns_arg="$1"; else REST+=("$1"); fi
        shift
        ;;
    esac
  done
  NAMESPACE="${ns_arg:-${NAMESPACE:-$SRC_NAMESPACE}}"
  NAMESPACE="${NAMESPACE#/}"
  NAMESPACE="${NAMESPACE%/}"
  # gno.land path elements: lowercase letters, digits and "_", the first
  # starting with a letter (r/sys/names registers that first element).
  # The first element is a registered name, which may hold hyphens (nym-pigeon999).
  [[ "$NAMESPACE" =~ ^[a-z][a-z0-9_-]*(/[a-z0-9_]+)*$ && "$NAMESPACE" != *-/* && "$NAMESPACE" != *- ]] ||
    die "invalid namespace '$NAMESPACE' (expected e.g. jinoosss, jinoosss/rc2 or nym-pigeon999/rc0)"
  [[ -n "$CHAIN_ID" ]] || die "set CHAIN_ID in config/deploy.local.env (or --chain-id)"
  [[ -n "$RPC_URL" ]] || die "set RPC_URL in config/deploy.local.env (or --remote)"
  [[ -n "$DEPLOY_KEY" ]] || die "set DEPLOY_KEY in config/deploy.local.env (or --key): a gnokey key name"
  [[ "$PASSWORD_STDIN" == 0 || "$PASSWORD_STDIN" == 1 ]] || die "PASSWORD_STDIN must be 0 or 1"

  # shellcheck disable=SC2034 # read by the calling scripts
  COO_PATH="gno.land/r/$NAMESPACE/coo"
  # shellcheck disable=SC2034
  ACCESS_PATH="$COO_PATH/access"
  # shellcheck disable=SC2034
  TREASURY_PATH="$COO_PATH/treasury"

  REMOTE="$(gnokey_remote "$RPC_URL")"
  RPC_HTTP="${RPC_URL%/}"
  [[ "$RPC_HTTP" == http://* || "$RPC_HTTP" == https://* ]] || RPC_HTTP="http://$RPC_HTTP"
  check_network
  KEY_HOME="$(gnokey_home)"
  check_deploy_key
  refuse_dev_address "the signing key ($DEPLOY_KEY)" "$SIGNER_ADDR"
  COMMON=(-chainid "$CHAIN_ID" -remote "$REMOTE" -home "$KEY_HOME")
  # The key password is taken once (see unlock_key) and fed to every gnokey
  # call, so a run needs no further input after the confirmation.
  COMMON+=(-insecure-password-stdin)
  PW=""
  if [[ "$PASSWORD_STDIN" == "1" ]]; then
    IFS= read -r PW || true
  fi
  SIM=()
  [[ $DRY -eq 1 ]] && SIM=(-simulate only)
  return 0
}


# gnokey_home prints the gnokey home in effect: GNOKEY_HOME (or --home), else
# gnokey's own default ($GNOHOME, then $GNO_HOME, then <OS config dir>/gno,
# as in gnovm/pkg/gnoenv). Resolving it here lets the plan show it and the key
# check look in the same place gnokey will.
gnokey_home() {
  if [[ -n "$GNOKEY_HOME" ]]; then echo "$GNOKEY_HOME"
  elif [[ -n "${GNOHOME:-}" ]]; then echo "$GNOHOME"
  elif [[ -n "${GNO_HOME:-}" ]]; then echo "$GNO_HOME"
  elif [[ "$(uname -s)" == Darwin ]]; then echo "$HOME/Library/Application Support/gno"
  else echo "${XDG_CONFIG_HOME:-$HOME/.config}/gno"
  fi
}

# gnokey_remote URL: the -remote form of an RPC URL. http:// is dropped
# (host:port); https:// stays, with :443 added when no port is given (gno's
# RPC client adds it itself, older gnokey builds did not).
gnokey_remote() {
  local r="${1%/}"
  r="${r#http://}"
  if [[ "$r" == https://* ]]; then
    local host="${r#https://}"
    host="${host%%/*}"
    [[ "$host" == *:* ]] || r="https://$host:443${r#https://"$host"}"
  fi
  echo "$r"
}

# check_network stops unless the RPC answers and serves CHAIN_ID, before
# anything is signed (the chain id in the signature is the last line of
# defense; this catches a wrong RPC_URL or CHAIN_ID up front).
check_network() {
  local status net
  status="$(curl -fsS --max-time 20 "$RPC_HTTP/status" 2>&1)" || die "RPC $RPC_HTTP is not reachable: $status"
  net="$(grep -oE '"network"[[:space:]]*:[[:space:]]*"[^"]*"' <<<"$status" | head -1 | sed -E 's/.*"([^"]*)"$/\1/')"
  [[ -n "$net" ]] || die "no chain id (node_info.network) in $RPC_HTTP/status: is it a gno.land RPC?"
  [[ "$net" == "$CHAIN_ID" ]] || die "RPC $RPC_HTTP serves chain '$net', not CHAIN_ID '$CHAIN_ID'"
}

# check_deploy_key fails early when DEPLOY_KEY (a key name or g1 address) is
# not in the gnokey home, instead of after the first gnokey prompt, and sets
# SIGNER_ADDR to its address.
check_deploy_key() {
  [[ -d "$KEY_HOME" ]] || die "gnokey home not found: $KEY_HOME (set GNOKEY_HOME or --home)"
  local keys
  keys="$(gnokey list -home "$KEY_HOME" 2>/dev/null)" || die "gnokey list failed for home $KEY_HOME"
  SIGNER_ADDR="$(awk -v k="$DEPLOY_KEY" '
    { n = $0; sub(/^[0-9]+\. /, "", n); sub(/ \(.*/, "", n) }
    (n == k || index($0, "addr: " k " ")) && match($0, /addr: g1[02-9ac-hj-np-z]+/) {
      print substr($0, RSTART + 6, RLENGTH - 6); exit
    }' <<<"$keys")"
  [[ -n "$SIGNER_ADDR" ]] ||
    die "key '$DEPLOY_KEY' is not in gnokey home $KEY_HOME (gnokey list -home \"$KEY_HOME\"; set GNOKEY_HOME or --home)"
}

# is_address S: a lowercase bech32 g1 address.
is_address() { [[ "$1" =~ ^g1[02-9ac-hj-np-z]{38}$ ]]; }

# dev_account_name ADDR prints the config/dev-accounts.json account that has
# ADDR (empty when none). Those mnemonics are public.
dev_account_name() {
  awk -v a="\"$1\"" '
    /^[[:space:]]*"[A-Za-z0-9_]+"[[:space:]]*:[[:space:]]*\{/ { n = $1; gsub(/[":]/, "", n) }
    /"address"/ && index($0, a) { print n; exit }' "$ROOT/config/dev-accounts.json"
}

# refuse_dev_address LABEL ADDR: off the dev chain, stops when ADDR is one of
# the public config/dev-accounts.json keys (anyone can sign with them).
refuse_dev_address() {
  [[ "$CHAIN_ID" == dev || -z "$2" ]] && return 0
  local name
  name="$(dev_account_name "$2")"
  [[ -z "$name" ]] ||
    die "$1 is $2, the public dev '$name' key of config/dev-accounts.json: anyone can sign with it; refusing on chain $CHAIN_ID"
}

# check_password signs an empty tx offline (no network, nothing broadcast)
# to tell whether PW unlocks DEPLOY_KEY.
check_password() {
  local tx ok=1
  tx="$(mktemp)"
  printf '{"msg":[],"fee":{"gas_wanted":"1","gas_fee":"1ugnot"},"signatures":null,"memo":""}' >"$tx"
  if gnokey sign -tx-path "$tx" -chainid "$CHAIN_ID" -account-number 0 -account-sequence 0 \
    -home "$KEY_HOME" -insecure-password-stdin -output-document /dev/null "$DEPLOY_KEY" \
    <<<"$PW" >/dev/null 2>&1; then
    ok=0
  fi
  rm -f "$tx"
  return "$ok"
}

# unlock_key asks the password of DEPLOY_KEY once on the terminal (3 tries)
# and checks it before anything is sent; with --password-stdin it checks the
# password read from stdin instead.
unlock_key() {
  if [[ "$PASSWORD_STDIN" == "1" ]]; then
    check_password || die "wrong password for $DEPLOY_KEY (read from stdin)"
    return 0
  fi
  { : </dev/tty; } 2>/dev/null || die "no terminal to ask the password of $DEPLOY_KEY: pass it with --password-stdin"
  local try
  for try in 1 2 3; do
    IFS= read -r -s -p "Password for $DEPLOY_KEY: " PW </dev/tty || true
    echo >/dev/tty
    check_password && return 0
    echo "wrong password ($try/3)" >&2
  done
  die "could not unlock $DEPLOY_KEY"
}

# gk runs gnokey with the password unlock_key took.
gk() { gnokey "$@" <<<"$PW"; }

# confirm asks to type the chain id before a broadcast.
# Then takes the key password once (unlock_key); every later step runs
# without input.
confirm() {
  if [[ $DRY -eq 0 && $YES -eq 0 ]]; then
    local answer
    read -r -p "Type the chain id ($CHAIN_ID) to broadcast: " answer </dev/tty
    [[ "$answer" == "$CHAIN_ID" ]] || { echo "aborted"; exit 1; }
  fi
  unlock_key
}

# call_realm <pkgpath> <func> [args...]: MsgCall signed by DEPLOY_KEY.
# CALL_SIMULATE=1 call_realm … only simulates it, even in a broadcast run.
call_realm() {
  local pkg="$1" fn="$2" a args=() sim=("${SIM[@]+"${SIM[@]}"}")
  shift 2
  for a in "$@"; do args+=(-args "$a"); done
  [[ "${CALL_SIMULATE:-0}" == 1 ]] && sim=(-simulate only)
  gk maketx call -pkgpath "$pkg" -func "$fn" "${args[@]+"${args[@]}"}" -gas-wanted "${CALL_GAS:-30000000}" \
    -gas-fee "$GAS_FEE" "${sim[@]+"${sim[@]}"}" "${COMMON[@]}" "$DEPLOY_KEY"
}

# qeval_data <pkgpath> <expr>: the payload of a qeval, e.g. `(true bool)`.
# Fails, printing gnokey's message, when the query does (unreachable RPC,
# missing realm, panic): a failed query is never read as an answer.
qeval_data() {
  local out
  out="$(gnokey query vm/qeval --data "$1.$2" -remote "$REMOTE" 2>&1)" || {
    echo "$out" >&2
    return 1
  }
  sed -n 's/^data: //p' <<<"$out"
}

# qeval_bool <pkgpath> <expr>: prints true or false; fails on anything else.
qeval_bool() {
  local d
  d="$(qeval_data "$1" "$2")" || return 1
  case "$d" in
  "(true bool)") echo true ;;
  "(false bool)") echo false ;;
  *) echo "unexpected answer to $1.$2: $d" >&2; return 1 ;;
  esac
}

# qeval_string <pkgpath> <expr>: prints a string or address result unquoted
# (results without quotes or backslashes, as addresses, URLs and JSON
# numbers are, come out as they are; JSON is printed with its \" escapes).
qeval_string() {
  local d
  d="$(qeval_data "$1" "$2")" || return 1
  [[ "$d" =~ ^\(\"(.*)\"\ [^\ ]+\)$ ]] || { echo "unexpected answer to $1.$2: $d" >&2; return 1; }
  printf '%s\n' "${BASH_REMATCH[1]}"
}

# bank_ugnot <addr>: the account's ugnot balance (0 when it has none).
bank_ugnot() {
  local out coins
  out="$(gnokey query "bank/balances/$1" -remote "$REMOTE" 2>&1)" || {
    echo "$out" >&2
    return 1
  }
  coins="$(sed -n 's/^data: "\(.*\)"$/\1/p' <<<"$out")"
  [[ ",$coins," =~ ,([0-9]+)ugnot, ]] && echo "${BASH_REMATCH[1]}" || echo 0
}

# pkg_exists <pkgpath>: true when the package is on chain, false when the
# chain says it is not; any other failure (RPC down, …) stops the script.
pkg_exists() {
  local out
  if out="$(gnokey query vm/qfile -data "$1" -remote "$REMOTE" 2>&1)"; then
    return 0
  fi
  grep -qE 'is not available|invalid package' <<<"$out" && return 1
  echo "$out" >&2
  die "could not look up $1 on $REMOTE"
}
