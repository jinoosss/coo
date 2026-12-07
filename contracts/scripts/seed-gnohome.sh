#!/usr/bin/env bash
# Seed a project-local GNOHOME module cache from $GNOROOT/examples so that
# `gno test` resolves dependencies (avl, ufmt, grc20, grc20reg, ...) from the
# same sources gnodev uses, without downloading from a remote chain.
#
# Usage: scripts/seed-gnohome.sh <gnohome> [gnoroot]
set -euo pipefail

GNOHOME_DIR="${1:?usage: seed-gnohome.sh <gnohome> [gnoroot]}"
GNOROOT_DIR="${2:-${GNOROOT:-$(gno env GNOROOT 2>/dev/null | sed -e 's/^GNOROOT=//' -e 's/"//g')}}"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
EXAMPLES="$GNOROOT_DIR/examples"
MOD="$GNOHOME_DIR/pkg/mod"
STAMP="$MOD/.coo-seeded"

if [[ ! -d "$EXAMPLES/gno.land" ]]; then
  echo "seed-gnohome: examples not found under $EXAMPLES" >&2
  exit 1
fi

# The stamp names the examples dir and the gno build and checkout it comes
# from, so upgrading gno (same path, new sources) reseeds the cache.
GNO_VERSION="$(gno version 2>/dev/null || true)"
GNO_COMMIT="$(git -C "$GNOROOT_DIR" rev-parse HEAD 2>/dev/null || true)"
STAMP_TEXT="$(printf '%s\n%s\n%s' "$EXAMPLES" "${GNO_VERSION:-unknown gno version}" "${GNO_COMMIT:-no git checkout}")"

if [[ -f "$STAMP" && "$(cat "$STAMP")" == "$STAMP_TEXT" ]]; then
  exit 0
fi

rm -rf "$MOD"
mkdir -p "$MOD/.markers"
cp -R "$EXAMPLES/gno.land" "$MOD/gno.land"

# One marker per module, named after the package address of its module path.
modules=()
while IFS= read -r f; do
  m="$(sed -n 's/^module *= *"\(.*\)"/\1/p' "$f" | head -1)"
  [[ -n "$m" ]] && modules+=("$m")
done < <(find "$MOD/gno.land" -name gnomod.toml)

python3 "$SCRIPT_DIR/pkgaddr.py" "${modules[@]}" | while IFS= read -r addr; do
  : > "$MOD/.markers/$addr"
done

printf '%s\n' "$STAMP_TEXT" > "$STAMP"
echo "seed-gnohome: seeded ${#modules[@]} modules from $EXAMPLES into $MOD"
