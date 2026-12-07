#!/usr/bin/env bash
# Idempotent dev bootstrap: allowlist alice as a campaign creator and
# register the dev keeper (needed to gatekeep shared campaigns).
source "$(dirname "$0")/lib.sh"

wait_rpc
ensure_keys

ALICE="$(addr_of alice)"
if [[ "$(qeval "$COO.CanCreate(\"$ALICE\")")" == "true" ]]; then
  log "alice is already a creator"
else
  call platform AddCreator "$ALICE"
fi
KEEPER="$(addr_of keeper)"
if [[ "$(qeval "$COO.IsKeeper(\"$KEEPER\")")" == "true" ]]; then
  log "keeper already holds the keeper role"
else
  CALL_PKG="$ACCESS" call platform GrantRole 1 "$KEEPER" # access.RoleKeeper
fi
if [[ -n "$(qeval "$COO.KeeperURL(\"$KEEPER\")")" ]]; then
  log "keeper is already listed"
else
  call platform RegisterKeeper "$KEEPER" "${KEEPER_URL:-http://127.0.0.1:8095}"
fi
log "config: $(qeval "$COO.ConfigJSON()")"
