#!/usr/bin/env bash
# Registers a keeper (claim relayer) of a deployed Coo realm in two calls:
# the keeper role in the access realm (access.GrantRole), which lets it
# gatekeep shared campaigns, then its URL listing in the Coo realm
# (RegisterKeeper, read by KeeperURL()). Signed by the access admin (the
# deployer) or a member of its governance role.
#
#   scripts/register-keeper.sh [--dry-run]       # KEEPER, KEEPER_URL and the
#                                                # network from config/deploy*.env
#   scripts/register-keeper.sh [namespace] --keeper <g1…> [--url https://keeper.example] \
#     [--config FILE] [--chain-id <id> --remote <rpc> --key <admin gnokey key>] [--dry-run]
#   scripts/register-keeper.sh … --unregister
#
# Re-running with another --url updates the listed endpoint. --unregister
# revokes the role and removes the listing. Either way the script reads the
# result back (access.HasRole, KeeperURL) and exits non-zero unless the
# keeper ended up registered, or unregistered, as asked; a query that fails
# is an error, never taken for "no role". The public config/dev-accounts.json
# keys are refused (signer, KEEPER) on any chain but the local "dev".
set -euo pipefail
# shellcheck source=deploy-common.sh
source "$(dirname "$0")/deploy-common.sh"

usage() {
  sed -n '2,/^set -euo/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//'
  echo "Common options:"
  usage_common
}

# shellcheck disable=SC2034 # read by parse_common
VALUE_FLAGS="--keeper --url"
parse_common "$@"
KEEPER="${KEEPER:-}"
URL="${KEEPER_URL:-}"
UNREGISTER=0
set -- "${REST[@]+"${REST[@]}"}"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --keeper) KEEPER="${2:?}"; shift 2 ;;
    --url) URL="${2:?}"; shift 2 ;;
    --unregister) UNREGISTER=1; shift ;;
    *) die "unknown argument $1 (see --help)" ;;
  esac
done
is_address "$KEEPER" || die "set KEEPER in config/deploy.local.env (or --keeper): a g1… address"
refuse_dev_address "KEEPER" "$KEEPER"
[[ -z "$URL" || "$URL" =~ ^https?://[^[:space:]\"\\]+$ ]] || die "--url must be http(s)://… without spaces"
[[ "$CHAIN_ID" == "dev" || -z "$URL" || "$URL" == https://* ]] || echo "warning: a public keeper should use https" >&2

echo "Keeper $([[ $UNREGISTER -eq 1 ]] && echo removal || echo registration)"
echo "  realm   $COO_PATH ($CHAIN_ID)"
echo "  access  $ACCESS_PATH"
echo "  keeper  $KEEPER"
[[ $UNREGISTER -eq 0 ]] && echo "  url     ${URL:-<unlisted>}"
echo "  signer  $DEPLOY_KEY $SIGNER_ADDR (must be the access admin or governance)"
echo "  home    $KEY_HOME"
confirm

ROLE_KEEPER=1 # access.RoleKeeper
# has_role prints true or false. Assign it (role="$(has_role)") so that a
# failed query stops the script instead of reading as false.
has_role() {
  qeval_bool "$ACCESS_PATH" "HasRole($ROLE_KEEPER, \"$KEEPER\")" || die "could not read the keeper role from $ACCESS_PATH"
}
keeper_url() {
  qeval_string "$COO_PATH" "KeeperURL(\"$KEEPER\")" || die "could not read KeeperURL from $COO_PATH"
}

if [[ $UNREGISTER -eq 1 ]]; then
  # The role is what lets it relay and gatekeep; the listing is informational.
  ROLE="$(has_role)"
  if [[ "$ROLE" == true ]]; then
    call_realm "$ACCESS_PATH" RevokeRole "$ROLE_KEEPER" "$KEEPER"
  else
    echo "  (no keeper role to revoke)"
  fi
  # UnregisterKeeper fails with "not a listed keeper" when there is nothing
  # to remove: simulate it first, so that case costs no fee. Any other
  # failure is an error.
  if out="$(CALL_SIMULATE=1 call_realm "$COO_PATH" UnregisterKeeper "$KEEPER" 2>&1)"; then
    call_realm "$COO_PATH" UnregisterKeeper "$KEEPER"
  elif grep -q "not a listed keeper" <<<"$out"; then
    echo "  (no listing to remove)"
  else
    echo "$out" >&2
    die "UnregisterKeeper failed"
  fi
else
  ROLE="$(has_role)"
  if [[ "$ROLE" == true ]]; then
    echo "  (keeper role already granted)"
  else
    call_realm "$ACCESS_PATH" GrantRole "$ROLE_KEEPER" "$KEEPER"
  fi
  if [[ $DRY -eq 1 && "$ROLE" == false ]]; then
    echo "  skipped RegisterKeeper simulation: it needs the role granted above"
  else
    call_realm "$COO_PATH" RegisterKeeper "$KEEPER" "$URL"
  fi
fi
[[ $DRY -eq 1 ]] && { echo "Dry run done."; exit 0; }

# Read the result back.
ROLE="$(has_role)"
LISTED_URL="$(keeper_url)"
echo "HasRole:   $ROLE"
echo "KeeperURL: ${LISTED_URL:-<none>}"
if [[ $UNREGISTER -eq 1 ]]; then
  [[ "$ROLE" == false && -z "$LISTED_URL" ]] || die "$KEEPER still holds the keeper role or a listing on $COO_PATH"
  echo "Keeper $KEEPER is unregistered: it can no longer relay claims or gatekeep shared campaigns."
else
  [[ "$ROLE" == true ]] || die "$KEEPER does not hold the keeper role after the grant"
  [[ "$LISTED_URL" == "$URL" ]] || die "KeeperURL is '$LISTED_URL', expected '$URL'"
  echo "The keeper pays gas up front: keep its account funded (COO_MIN_BALANCE alerts when it runs low)."
fi
