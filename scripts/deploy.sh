#!/usr/bin/env bash
# Deploys Coo under a namespace: the pure packages, the access realm, the
# treasury and the Coo realm, with every package path (imports and
# gnomod.toml) rewritten from gno.land/{p,r}/jinoosss/… to gno.land/{p,r}/<namespace>/….
#
#   cp config/deploy.local.env.example config/deploy.local.env   # fill in once
#   scripts/deploy.sh --dry-run        # then without --dry-run
#   scripts/deploy.sh [namespace] [--config FILE] [--chain-id <id> --remote <rpc> --key <key>]
#   scripts/deploy.sh [namespace] --configure-only   # re-apply the settings below
#
# Every setting is a key of config/deploy.env; flags override it.
#
#   gno.land/p/<ns>/access/v0            access manager (admin, roles)
#   gno.land/p/<ns>/coo/fault/v0         coded errors
#   gno.land/p/<ns>/coo/linkkey/v0       link keys: claim signatures, sealed amounts
#   gno.land/p/<ns>/coo/campaign/v0      domain model: campaigns, links, rules, fees
#   gno.land/p/<ns>/coo/v0               packed storage of campaigns, links, cards
#   gno.land/r/<ns>/coo/access     permissions: admin; keeper, treasury
#                                  manager and governance roles
#   gno.land/r/<ns>/coo/treasury   service-fee treasury (manager role withdraws)
#   gno.land/r/<ns>/coo            the Coo realm (fees go to the treasury)
#
# The signing key becomes the admin of the access realm, which governs the
# Coo realm and the treasury. It holds no role: grant the keeper role with
# scripts/register-keeper.sh and the treasury manager role to another key
# (access.GrantRole). Deploying is public and irreversible: each path can be
# used only once per chain. Run with --dry-run first. Guide: docs/deploy.md.
#
# Before anything is signed the script checks that the RPC serves CHAIN_ID,
# that the imported packages are on chain, that none of the eight paths is
# taken, and that the signer can pay (about 29 GNOT at gnodev prices). After
# the packages it applies the settings (closing creation first when
# OPEN_CREATION=false), then checks that the signer is the access admin and the
# realm reports the configured settings. If a step fails, it prints what was
# already applied.
#
# Initial settings (config keys, or flags). Empty keeps the realm's value.
#   --creators g1a,g1b   allowlist campaign creators      (env CREATORS)
#   --closed-creation    only the allowlist may create   (env OPEN_CREATION=false)
#   --open-creation      anyone may create (the realm's default) (env OPEN_CREATION=true)
#   --fees C,L           campaign and per-gift fee, ugnot (env CAMPAIGN_FEE / LINK_FEE)
#   --card-len N         message card size, chars         (env CARD_LEN)
#   --claim-fee N        ugnot paid per claim to keepers  (env CLAIM_FEE)
#   --shared-per-hour N  claims per hour of a shared QR   (env SHARED_CLAIMS_PER_HOUR)
#   --max-deposit COINS  storage deposit cap per addpkg   (env MAX_DEPOSIT)
#   --configure-only     deploy nothing: apply the settings above to the
#                        realm already deployed under the namespace (signed
#                        by its admin or governance); creators are only added
#   --no-balance-check   skip the signer balance check (chains with other
#                        storage prices)
# The public config/dev-accounts.json keys are refused (signer, CREATORS) on
# any chain but the local "dev".
set -euo pipefail
# shellcheck source=deploy-common.sh
source "$(dirname "$0")/deploy-common.sh"

usage() {
  sed -n '2,/^set -euo/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//'
  echo "Common options:"
  usage_common
}

# shellcheck disable=SC2034 # read by parse_common
VALUE_FLAGS="--creators --fees --card-len --claim-fee --shared-per-hour --max-deposit"
parse_common "$@"
CREATORS="${CREATORS:-}"
OPEN_CREATION="${OPEN_CREATION:-}"
CAMPAIGN_FEE="${CAMPAIGN_FEE:-}"
LINK_FEE="${LINK_FEE:-}"
CARD_LEN="${CARD_LEN:-}"
CLAIM_FEE="${CLAIM_FEE:-}"
SHARED_CLAIMS_PER_HOUR="${SHARED_CLAIMS_PER_HOUR:-}"
MAX_DEPOSIT="${MAX_DEPOSIT:-}"
ADDPKG_GAS="${ADDPKG_GAS:-400000000}"
CONFIGURE_ONLY=0
BALANCE_CHECK=1
set -- "${REST[@]+"${REST[@]}"}"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --creators) CREATORS="${2:?}"; shift 2 ;;
    --open-creation) OPEN_CREATION=true; shift ;;
    --closed-creation) OPEN_CREATION=false; shift ;;
    --fees)
      [[ "${2:-}" =~ ^[0-9]+,[0-9]+$ ]] || die "--fees takes CAMPAIGN,LINK in ugnot, e.g. --fees 1000000,10000 (0 for none)"
      CAMPAIGN_FEE="${2%%,*}"; LINK_FEE="${2#*,}"; shift 2 ;;
    --card-len) CARD_LEN="${2:?}"; shift 2 ;;
    --claim-fee) CLAIM_FEE="${2:?}"; shift 2 ;;
    --shared-per-hour) SHARED_CLAIMS_PER_HOUR="${2:?}"; shift 2 ;;
    --max-deposit) MAX_DEPOSIT="${2:?}"; shift 2 ;;
    --configure-only) CONFIGURE_ONLY=1; shift ;;
    --no-balance-check) BALANCE_CHECK=0; shift ;;
    *) die "unknown argument $1 (see --help)" ;;
  esac
done
[[ -z "$OPEN_CREATION" || "$OPEN_CREATION" == true || "$OPEN_CREATION" == false ]] ||
  die "OPEN_CREATION must be true, false or empty (keep the realm's value)"
[[ "$ADDPKG_GAS" =~ ^[1-9][0-9]*$ ]] || die "ADDPKG_GAS must be a positive integer"
for v in "$CAMPAIGN_FEE" "$LINK_FEE" "$CARD_LEN" "$CLAIM_FEE" "$SHARED_CLAIMS_PER_HOUR"; do
  [[ -z "$v" || "$v" =~ ^[0-9]+$ ]] || die "fees, card length and the shared limit are non-negative integers"
done
[[ -z "$CARD_LEN" || "$CARD_LEN" -le 4096 ]] || die "CARD_LEN must be 0..4096"
[[ -z "$CLAIM_FEE" || "$CLAIM_FEE" -le 1000000 ]] || die "CLAIM_FEE must be 0..1000000 ugnot"
[[ -z "$SHARED_CLAIMS_PER_HOUR" || ( "$SHARED_CLAIMS_PER_HOUR" -ge 1 && "$SHARED_CLAIMS_PER_HOUR" -le 10000 ) ]] ||
  die "SHARED_CLAIMS_PER_HOUR must be 1..10000"

# CREATORS: comma-separated g1 addresses (spaces around commas are fine).
CREATOR_LIST=()
IFS=',' read -r -a _creators <<<"$CREATORS"
for c in "${_creators[@]+"${_creators[@]}"}"; do
  c="${c//[[:space:]]/}"
  [[ -z "$c" ]] && continue
  is_address "$c" || die "CREATORS: '$c' is not a g1 address (lowercase bech32, 40 chars)"
  [[ " ${CREATOR_LIST[*]-} " == *" $c "* ]] && continue
  refuse_dev_address "creator" "$c"
  CREATOR_LIST+=("$c")
done
unset _creators

# Storage deposit of the eight packages, in ugnot: 20.9 GNOT measured on
# gnodev (100 ugnot per byte), plus 10%. Each tx adds its GAS_FEE.
STORAGE_ESTIMATE=23000000

WORK="$(mktemp -d)"
# What has been done so far, reported if a later step fails.
PHASE=check # check, publish, configure, verify, finished
PUBLISHED=()
APPLIED=()

report_failure() {
  local p a
  echo >&2
  echo "Stopped while trying to $PHASE. Done on $CHAIN_ID before the failure:" >&2
  for p in "${PUBLISHED[@]+"${PUBLISHED[@]}"}"; do echo "  published  $p" >&2; done
  for a in "${APPLIED[@]+"${APPLIED[@]}"}"; do echo "  applied    $COO_PATH.$a" >&2; done
  [[ ${#PUBLISHED[@]} -eq 0 && ${#APPLIED[@]} -eq 0 ]] && echo "  nothing" >&2
  if [[ "$PHASE" == publish ]]; then
    if [[ ${#PUBLISHED[@]} -gt 0 ]]; then
      echo "Those paths are now taken: fix the cause, then deploy under a new namespace." >&2
    else
      echo "Nothing was published: fix the cause and run again." >&2
    fi
  else
    echo "The packages are deployed. Fix the cause, then re-apply the settings with" >&2
    echo "  scripts/deploy.sh $NAMESPACE --configure-only   (same config and flags)" >&2
  fi
  if [[ "$PHASE" != publish && "$OPEN_CREATION" == false && " ${APPLIED[*]-} " != *" SetOpenCreation false "* ]] &&
    [[ "$(config_field openCreation 2>/dev/null || true)" != false ]]; then
    echo "WARNING: campaign creation is still open to everyone on $COO_PATH." >&2
  fi
}

on_exit() {
  local rc=$?
  rm -rf "$WORK"
  [[ $rc -ne 0 && $DRY -eq 0 && "$PHASE" != check && "$PHASE" != finished ]] && report_failure
  return 0
}
trap on_exit EXIT

# The realm's ConfigJSON(), unescaped, in CONFIG; config_field NAME reads a
# scalar of it (strings and numbers unquoted).
CONFIG=""
read_config() {
  CONFIG="$(qeval_string "$COO_PATH" "ConfigJSON()")" || die "could not read $COO_PATH.ConfigJSON()"
  CONFIG="${CONFIG//\\\"/\"}"
}
config_field() {
  grep -oE "\"$1\":(\"[^\"]*\"|true|false|-?[0-9]+)" <<<"$CONFIG" | head -1 | sed -E 's/^"[^"]*"://; s/^"(.*)"$/\1/'
}

# plan_calls fills CALLS with the Coo realm calls ("Func arg …") that bring the
# realm's settings to the configured ones, closing creation first and
# opening it last.
CALLS=()
plan_calls() {
  read_config
  local open cf lf len fee per c can
  open="$(config_field openCreation)"
  cf="$(config_field campaignFee)"
  lf="$(config_field linkFee)"
  len="$(config_field cardLen)"
  fee="$(config_field claimFee)"
  per="$(config_field sharedClaimsPerHour)"
  [[ "$open" =~ ^(true|false)$ && "$cf" =~ ^[0-9]+$ && "$lf" =~ ^[0-9]+$ && "$len" =~ ^[0-9]+$ &&
    "$fee" =~ ^[0-9]+$ && "$per" =~ ^[0-9]+$ ]] ||
    die "unexpected ConfigJSON() of $COO_PATH: $CONFIG"
  CALLS=()
  [[ "$OPEN_CREATION" == false && "$open" == true ]] && CALLS+=("SetOpenCreation false")
  for c in "${CREATOR_LIST[@]+"${CREATOR_LIST[@]}"}"; do
    # While creation is open CanCreate is true for everyone; AddCreator is
    # idempotent, so add them all.
    if [[ "$open" == false ]]; then
      can="$(qeval_bool "$COO_PATH" "CanCreate(\"$c\")")" || die "could not read CanCreate($c)"
      [[ "$can" == true ]] && continue
    fi
    CALLS+=("AddCreator $c")
  done
  [[ "${CAMPAIGN_FEE:-$cf}" != "$cf" || "${LINK_FEE:-$lf}" != "$lf" ]] && CALLS+=("SetFees ${CAMPAIGN_FEE:-$cf} ${LINK_FEE:-$lf}")
  [[ -n "$CARD_LEN" && "$CARD_LEN" != "$len" ]] && CALLS+=("SetCardLength $CARD_LEN")
  [[ -n "$CLAIM_FEE" && "$CLAIM_FEE" != "$fee" ]] && CALLS+=("SetClaimFee $CLAIM_FEE")
  [[ -n "$SHARED_CLAIMS_PER_HOUR" && "$SHARED_CLAIMS_PER_HOUR" != "$per" ]] && CALLS+=("SetSharedClaimsPerHour $SHARED_CLAIMS_PER_HOUR")
  [[ "$OPEN_CREATION" == true && "$open" == false ]] && CALLS+=("SetOpenCreation true")
  return 0
}

# verify_settings stops unless the realm reports the configured settings.
verify_settings() {
  local c can bad=()
  read_config
  [[ -z "$OPEN_CREATION" || "$(config_field openCreation)" == "$OPEN_CREATION" ]] || bad+=("openCreation is $(config_field openCreation)")
  [[ -z "$CAMPAIGN_FEE" || "$(config_field campaignFee)" == "$CAMPAIGN_FEE" ]] || bad+=("campaignFee is $(config_field campaignFee)")
  [[ -z "$LINK_FEE" || "$(config_field linkFee)" == "$LINK_FEE" ]] || bad+=("linkFee is $(config_field linkFee)")
  [[ -z "$CARD_LEN" || "$(config_field cardLen)" == "$CARD_LEN" ]] || bad+=("cardLen is $(config_field cardLen)")
  [[ -z "$CLAIM_FEE" || "$(config_field claimFee)" == "$CLAIM_FEE" ]] || bad+=("claimFee is $(config_field claimFee)")
  [[ -z "$SHARED_CLAIMS_PER_HOUR" || "$(config_field sharedClaimsPerHour)" == "$SHARED_CLAIMS_PER_HOUR" ]] ||
    bad+=("sharedClaimsPerHour is $(config_field sharedClaimsPerHour)")
  for c in "${CREATOR_LIST[@]+"${CREATOR_LIST[@]}"}"; do
    can="$(qeval_bool "$COO_PATH" "CanCreate(\"$c\")")" || die "could not read CanCreate($c)"
    [[ "$can" == true ]] || bad+=("$c cannot create")
  done
  [[ ${#bad[@]} -eq 0 ]] || die "the realm does not report the configured settings: ${bad[*]}"
}

if [[ $CONFIGURE_ONLY -eq 1 ]]; then
  pkg_exists "$COO_PATH" || die "$COO_PATH is not on $CHAIN_ID: deploy it first (without --configure-only)"
  AUTHORITY="$(qeval_bool "$ACCESS_PATH" "IsAuthority(\"$SIGNER_ADDR\")")" || die "could not read $ACCESS_PATH.IsAuthority"
  [[ "$AUTHORITY" == true ]] ||
    die "the signer $SIGNER_ADDR is neither the admin nor the governance of $ACCESS_PATH"
  plan_calls
  echo "Configure plan"
  echo "  chain       $CHAIN_ID ($REMOTE)"
  echo "  realm       $COO_PATH"
  echo "  signer      $DEPLOY_KEY ($SIGNER_ADDR)"
  echo "  gnokey home $KEY_HOME"
  for c in "${CALLS[@]+"${CALLS[@]}"}"; do echo "  call        $c"; done
  [[ ${#CALLS[@]} -eq 0 ]] && { echo "  nothing to change: the realm already has the configured settings"; exit 0; }
  [[ " ${CALLS[*]} " == *" SetOpenCreation true "* ]] && echo "  note        SetOpenCreation true lets anyone create campaigns (OPEN_CREATION=true)"
  echo "  mode        $([[ $DRY -eq 1 ]] && echo 'DRY RUN (simulate only)' || echo 'BROADCAST')"
  confirm
  PHASE=configure
  for c in "${CALLS[@]}"; do
    echo "→ $c"
    # shellcheck disable=SC2086 # "Func arg …": addresses and numbers only
    call_realm "$COO_PATH" $c
    [[ $DRY -eq 1 ]] || APPLIED+=("$c")
  done
  [[ $DRY -eq 1 ]] && { echo "Dry run done."; exit 0; }
  PHASE=verify
  verify_settings
  PHASE=finished
  echo "Settings applied and checked ($(IFS=,; echo "${CALLS[*]}"))."
  exit 0
fi

# source dir (relative to contracts/), in dependency order.
PKGS=(
  "p/$SRC_NAMESPACE/access/v0"
  "p/$SRC_NAMESPACE/coo/fault/v0"
  "p/$SRC_NAMESPACE/coo/linkkey/v0"
  "p/$SRC_NAMESPACE/coo/campaign/v0"
  "p/$SRC_NAMESPACE/coo/v0"
  "r/$SRC_NAMESPACE/coo/access"
  "r/$SRC_NAMESPACE/coo/treasury"
  "r/$SRC_NAMESPACE/coo"
)

# stage <rel dir> -> prints the staged dir. Only package sources: tests,
# filetests and nested packages stay behind.
stage() {
  local rel="$1" dst="$WORK/${1//\//_}" f
  mkdir -p "$dst"
  find "$ROOT/contracts/$rel" -maxdepth 1 -type f \( -name '*.gno' -o -name 'gnomod.toml' \) \
    ! -name '*_test.gno' ! -name '*_filetest.gno' -exec cp {} "$dst/" \;
  for f in "$dst"/*; do
    sed -i.bak -e "s#gno\.land/p/$SRC_NAMESPACE/#gno.land/p/$NAMESPACE/#g" \
      -e "s#gno\.land/r/$SRC_NAMESPACE/#gno.land/r/$NAMESPACE/#g" "$f"
    rm -f "$f.bak"
  done
  echo "$dst"
}

target_of() { # p/jinoosss/coo/campaign/v0 -> gno.land/p/<ns>/coo/campaign/v0
  local rel="$1"
  echo "gno.land/${rel:0:1}/$NAMESPACE/${rel#?/"$SRC_NAMESPACE"/}"
}

STAGED=()
for rel in "${PKGS[@]}"; do
  dir="$(stage "$rel")"
  want="$(target_of "$rel")"
  grep -q "^module = \"$want\"\$" "$dir/gnomod.toml" || die "staged $rel: gnomod.toml is not $want"
  if [[ "$NAMESPACE" != "$SRC_NAMESPACE" ]] &&
    grep -qE "gno\.land/[pr]/$SRC_NAMESPACE/" <<<"$(sed -e "s#gno\.land/[pr]/$NAMESPACE/##g" "$dir"/*)"; then
    die "staged $rel still references gno.land/{p,r}/$SRC_NAMESPACE/"
  fi
  STAGED+=("$want=$dir")
done

# Packages from elsewhere that the deployment imports (gno.land/p/nt/bptree/v0
# and the like) must already be on the chain: a missing one would fail the
# deploy halfway, after the first packages were published.
EXTERNAL="$(sed -nE 's#^[[:space:]]*(import[[:space:]]+)?([a-z_][a-z0-9_]*[[:space:]]+)?"(gno\.land/[pr]/[^"]+)"[[:space:]]*$#\3#p' \
  "$WORK"/*/*.gno | grep -vE "^gno\.land/[pr]/$NAMESPACE/" | sort -u || true)"
missing=()
while IFS= read -r dep; do
  [[ -z "$dep" ]] && continue
  pkg_exists "$dep" || missing+=("$dep")
done <<<"$EXTERNAL"
[[ ${#missing[@]} -eq 0 ]] || die "not found on $CHAIN_ID ($REMOTE): ${missing[*]} (publish them first)"

# Each path can be published once per chain: a taken one would stop the
# deploy halfway, with the packages before it already published.
taken=()
for s in "${STAGED[@]}"; do
  pkg_exists "${s%%=*}" && taken+=("${s%%=*}")
done
[[ ${#taken[@]} -eq 0 ]] ||
  die "already on $CHAIN_ID: ${taken[*]} (use a new namespace, e.g. $NAMESPACE/rc2; --configure-only re-applies settings to an existing deployment)"

# The signer pays the storage deposit and a gas fee per transaction.
TXS=$((${#STAGED[@]} + ${#CREATOR_LIST[@]}))
[[ "$OPEN_CREATION" == false ]] && TXS=$((TXS + 1))
[[ -n "$CAMPAIGN_FEE$LINK_FEE" ]] && TXS=$((TXS + 1))
[[ -n "$CARD_LEN" ]] && TXS=$((TXS + 1))
BALANCE="$(bank_ugnot "$SIGNER_ADDR")" || die "could not read the balance of $SIGNER_ADDR"
if [[ "$GAS_FEE" =~ ^([0-9]+)ugnot$ ]]; then
  ESTIMATE=$((STORAGE_ESTIMATE + TXS * BASH_REMATCH[1]))
else
  ESTIMATE=""
fi
if [[ $BALANCE_CHECK -eq 1 && -n "$ESTIMATE" && $BALANCE -lt $ESTIMATE ]]; then
  msg="the signer $SIGNER_ADDR holds ${BALANCE}ugnot; the deploy needs about ${ESTIMATE}ugnot (storage ~${STORAGE_ESTIMATE}ugnot at gnodev prices + $TXS × $GAS_FEE). Fund it, or pass --no-balance-check if this chain's storage is cheaper"
  if [[ $DRY -eq 1 ]]; then echo "warning: $msg" >&2; else die "$msg"; fi
fi

# Names under which the packages of this deployment are referenced (package
# names and import aliases): a dry run cannot resolve them before they exist.
OWN_NAMES="$({
  sed -nE 's/^package ([a-z_][a-z0-9_]*).*/\1/p' "$WORK"/*/*.gno
  sed -nE "s#^[[:space:]]*(import[[:space:]]+)?([a-z_][a-z0-9_]*)[[:space:]]+\"gno\\.land/[pr]/$NAMESPACE/.*#\\2#p" "$WORK"/*/*.gno
} | sort -u | paste -sd'|' -)"

echo "Deploy plan"
echo "  chain       $CHAIN_ID ($REMOTE)"
echo "  namespace   $NAMESPACE"
for s in "${STAGED[@]}"; do echo "  package     ${s%%=*}"; done
while IFS= read -r dep; do [[ -n "$dep" ]] && echo "  imports     $dep (on chain)"; done <<<"$EXTERNAL"
echo "  signer      $DEPLOY_KEY $SIGNER_ADDR (access admin: governs coo and treasury; holds no role)"
echo "  balance     ${BALANCE}ugnot (needs about ${ESTIMATE:-?}ugnot)"
echo "  gnokey home $KEY_HOME"
echo "  open        ${OPEN_CREATION:-default (true)}$([[ "$OPEN_CREATION" == false ]] && echo ' (closed right after the packages, before the other settings)')"
echo "  creators    ${CREATOR_LIST[*]:-<none>}"
echo "  fees        campaign ${CAMPAIGN_FEE:-default (0)}, link ${LINK_FEE:-default (0)} ugnot (to the treasury)"
echo "  card len    ${CARD_LEN:-default (400)}"
echo "  claim fee   ${CLAIM_FEE:-default (50000 ugnot)}"
echo "  shared/hour ${SHARED_CLAIMS_PER_HOUR:-default (300)}"
echo "  mode        $([[ $DRY -eq 1 ]] && echo 'DRY RUN (simulate only)' || echo 'BROADCAST')"
[[ "$CHAIN_ID" == "dev" ]] && echo "  note        chain id dev: a local gnodev (make chain loads the default namespace itself)"
confirm

PHASE=publish
deposit=()
[[ -n "$MAX_DEPOSIT" ]] && deposit=(-max-deposit "$MAX_DEPOSIT")
for s in "${STAGED[@]}"; do
  echo "→ addpkg ${s%%=*}"
  if [[ $DRY -eq 0 ]]; then
    gk maketx addpkg -pkgpath "${s%%=*}" -pkgdir "${s#*=}" -gas-wanted "$ADDPKG_GAS" -gas-fee "$GAS_FEE" \
      "${deposit[@]+"${deposit[@]}"}" "${COMMON[@]}" "$DEPLOY_KEY"
    PUBLISHED+=("${s%%=*}")
    continue
  fi
  # Dry run: a package importing one of this deployment cannot type-check
  # before that one exists on chain; only that failure is expected (the
  # missing imports, their uses, and the "v1 redeclared" their unresolved
  # names cause).
  if out="$(gk maketx addpkg -pkgpath "${s%%=*}" -pkgdir "${s#*=}" -gas-wanted "$ADDPKG_GAS" -gas-fee "$GAS_FEE" \
    "${deposit[@]+"${deposit[@]}"}" "${SIM[@]}" "${COMMON[@]}" "$DEPLOY_KEY" 2>&1)"; then
    echo "$out" | grep -E "^(GAS USED|STORAGE DELTA|STORAGE FEE|TOTAL TX COST|INFO):" || echo "  simulated ok"
  elif grep -qE "unknown import path \"gno\.land/[pr]/$NAMESPACE/" <<<"$out" &&
    ! grep -vqE "unknown import path|undefined: ($OWN_NAMES)\b|v[0-9]+ redeclared in this block|other declaration of v[0-9]+" \
      <<<"$(grep -E "\.gno:[0-9]+:[0-9]+: " <<<"$out" || true)"; then
    echo "  skipped: imports packages of this deployment that a dry run cannot load"
  else
    echo "$out" >&2
    die "simulation of ${s%%=*} failed"
  fi
done

if [[ $DRY -eq 1 ]]; then
  echo "Dry run done (packages that import each other only simulate once their dependencies exist;"
  echo "the settings are applied, and checked, after the packages)."
  exit 0
fi

# Settings: closing creation comes first, so a failure further on never
# leaves a realm open that was meant to be closed.
PHASE=configure
plan_calls
for c in "${CALLS[@]+"${CALLS[@]}"}"; do
  echo "→ $c"
  # shellcheck disable=SC2086 # "Func arg …": addresses and numbers only
  call_realm "$COO_PATH" $c
  APPLIED+=("$c")
done

# Whoever publishes the access realm first becomes its admin: on a chain
# without namespace checks that could be someone else.
PHASE=verify
IS_ADMIN="$(qeval_bool "$ACCESS_PATH" "IsAdmin(\"$SIGNER_ADDR\")")" || die "could not read $ACCESS_PATH.IsAdmin"
[[ "$IS_ADMIN" == true ]] || die "the signer $SIGNER_ADDR is not the admin of $ACCESS_PATH"
verify_settings
PHASE=finished

cat <<MSG

Deployed under $NAMESPACE on $CHAIN_ID (admin $ADMIN; settings checked):
  $COO_PATH
  $ACCESS_PATH
  $TREASURY_PATH
Next (docs/deploy.md):
  0. treasury manager (a key other than the admin's), when fees should be withdrawn:
       gnokey maketx call -pkgpath $ACCESS_PATH -func GrantRole -args 2 -args <manager address> …
     governance (optional operator: Coo settings and keepers, no funds), likewise with role 3:
       gnokey maketx call -pkgpath $ACCESS_PATH -func GrantRole -args 3 -args <governance address> …
  1. register the keeper (grants the keeper role, then lists its URL):
       scripts/register-keeper.sh $NAMESPACE --keeper <keeper address> --url <keeper https url> \\
         --chain-id $CHAIN_ID --remote $RPC_URL --key $DEPLOY_KEY --home "$KEY_HOME"
  2. keeper:  COO_CHAIN_ID=$CHAIN_ID COO_RPC_URL=$RPC_URL COO_REALM=$COO_PATH (docs/deploy.md, "Run the keeper");
              the funded keeper mnemonic goes only into a secrets file readable by the keeper,
              never on a command line
  3. web:     VITE_CHAIN_ID=$CHAIN_ID VITE_RPC_URL=$RPC_URL VITE_REALM=$COO_PATH VITE_KEEPER_URL=<keeper url> pnpm build
  check:      gnokey query vm/qeval --data '$COO_PATH.ConfigJSON()' -remote $REMOTE
MSG
