#!/usr/bin/env bash
# On-chain smoke test against a FRESH dev chain (campaign id must be 1):
# create -> AddLinks -> keeper Claim (test vector) -> replay rejected ->
# RevokeLink -> third-party Close rejected -> creator Close (refund) ->
# third-party and keeper Purge rejected -> creator Purge (link storage
# deleted).
# The signature is the scripts/vectors test vector for
# (campaign 1, recipient bob, keeper = dev "keeper" key), amounts are free.
source "$(dirname "$0")/lib.sh"

wait_rpc
ensure_keys

LINK1="2e18c3a488268dc655ce7efcfcdd78ef29fd4bcadfe6f5bf741228dac2e19811"
LINK2="d1c07c74b576746cebd75432777724d532cfb6be8e67330dd411bd69e2d0f244"
SIG1="92c78b74124fd24773d500cc2b58c317d9ca4f20336068b8806363189668eb8a7b2ca154ee11dac7c131344d43d382ac0140cfe8219d74bc8da3200f1d01a201"
BOB="$(addr_of bob)"
KEEPER="$(addr_of keeper)"
AMOUNT=1000000 MAX=2
# Message card of the realm's default size (dummy content).
CARD="$(printf 'Q%.0s' $(seq 1 852))"

if [[ "$(qeval "$COO.CampaignJSON(1)")" != "" ]]; then
  log "campaign 1 already exists; smoke needs a fresh chain"; exit 1
fi
END=$(( $(block_time) + 3600 ))
# CreateCampaign(title, asset, mode, pot, maxClaims, claimEnd, gatekeeper, options)
# (service fees default to 0)
call alice CreateCampaign --send "$(( AMOUNT * MAX ))ugnot" "Smoke gifts" ugnot fixed "$(( AMOUNT * MAX ))" "$MAX" "$END" "" ""
call alice AddLinks 1 "$LINK1:$CARD,$LINK2:$CARD"

bob0="$(bank_ugnot "$BOB")"; rel0="$(bank_ugnot "$KEEPER")"
call keeper Claim 1 "$LINK1" "$BOB" "$KEEPER" "$SIG1" 0 ""
bob1="$(bank_ugnot "$BOB")"; rel1="$(bank_ugnot "$KEEPER")"
log "bob +$(( bob1 - bob0 ))ugnot, keeper net $(( rel1 - rel0 ))ugnot (card storage refund minus gas)"
[[ $(( bob1 - bob0 )) -eq $AMOUNT ]] || { log "bob did not receive the gift"; exit 1; }

if call keeper Claim 1 "$LINK1" "$BOB" "$KEEPER" "$SIG1" 0 "" 2>/dev/null; then
  log "replay was accepted"; exit 1
fi
log "replay rejected as expected"

call alice RevokeLink 1 "$LINK2"
[[ "$(json_get "$(qeval "$COO.LinkJSON(1, \"$LINK2\")")" "d['revoked']")" == "True" ]] || { log "revoke failed"; exit 1; }

if out="$(call bob Close 1 2>&1)"; then
  log "a third party closed the campaign"; exit 1
fi
[[ "$out" == *"only the campaign creator can close"* ]] || { log "unexpected Close error: $out"; exit 1; }
log "third-party close rejected as expected"
call alice Close 1
[[ "$(qeval "$COO.LinkJSON(1, \"$LINK1\")")" != "" ]] || { log "Close must leave the link storage to Purge"; exit 1; }
for who in bob keeper; do
  if out="$(call "$who" Purge 1 0 2>&1)"; then
    log "$who purged the campaign"; exit 1
  fi
  [[ "$out" == *"only the campaign creator can purge"* ]] || { log "unexpected Purge error: $out"; exit 1; }
done
log "third-party and keeper purge rejected as expected"
call alice Purge 1 0
C="$(qeval "$COO.CampaignJSON(1)")"
log "campaign: status=$(json_get "$C" "d['status']") claimed=$(json_get "$C" "d['claimed']") refundedGift=$(json_get "$C" "d['refundedGift']") purged=$(json_get "$C" "d['purged']")"
[[ "$(qeval "$COO.LinkJSON(1, \"$LINK1\")")" == "" ]] || { log "link storage was not purged"; exit 1; }
[[ "$(qeval "$COO.IsSolvent()")" == *true* ]] || { log "reserves are not covered"; exit 1; }
log "smoke OK"
