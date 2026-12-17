#!/usr/bin/env bash
# Package paths of the contracts. The repository holds the namespace it is
# deployed under: every package lives in contracts/{p,r}/<namespace>/… and is
# published at gno.land/{p,r}/<namespace>/…, exactly as written. Each branch
# carries its own namespace (main and chain/mainnet: nym-coogift777; the test
# chain branches: the path deployed there, see scripts/promote.sh).
#
#   scripts/paths.sh namespace [REV]   the namespace, e.g. nym-coogift777
#   scripts/paths.sh realm [REV]       the Coo realm, gno.land/r/<namespace>/coo
#   scripts/paths.sh digest [REV]      sha256 of the deployable contract sources
#                                      with the namespace taken out: two commits
#                                      with the same digest publish the same code
#   scripts/paths.sh set <namespace>   moves the working tree to <namespace>
#
# REV reads a commit instead of the working tree. `set` moves the package
# directories, rewrites gno.land/{p,r}/<old>/ to gno.land/{p,r}/<new>/ in the
# contracts and in the keeper and web sources that name the realm (their
# local defaults; tests keep their own fixtures), and re-signs the claim
# vectors of the contract tests (the realm path is part of each signed claim).
# It needs go (contracts/scripts/vectors). Review and commit the result.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

die() { echo "error: $*" >&2; exit 1; }

# valid_namespace NS: path elements of lowercase letters, digits and "_"; the
# first one is a registered name and may hold single hyphens (nym-coogift777).
valid_namespace() {
  [[ "$1" =~ ^[a-z][a-z0-9_-]*(/[a-z][a-z0-9_]*)*$ && "$1" != *-/* && "$1" != *- && "$1" != *--* ]]
}

# list_files [REV]: files below contracts/p and contracts/r.
list_files() {
  if [[ -n "${1:-}" ]]; then
    git -C "$ROOT" ls-tree -r --name-only "$1" -- contracts/p contracts/r
  else
    (cd "$ROOT" && find contracts/p contracts/r -type f | LC_ALL=C sort)
  fi
}

# show_file PATH [REV]
show_file() {
  if [[ -n "${2:-}" ]]; then git -C "$ROOT" show "$2:$1"; else cat "$ROOT/$1"; fi
}

# namespace [REV]: from the module of the one contracts/r/<ns>/coo/gnomod.toml
# whose module is gno.land/r/<ns>/coo.
namespace() {
  local rev="${1:-}" f mod ns found=""
  if [[ -n "$rev" ]]; then
    git -C "$ROOT" rev-parse -q --verify "$rev^{commit}" >/dev/null || die "no such commit: $rev"
  fi
  while IFS= read -r f; do
    [[ "$f" == contracts/r/*/coo/gnomod.toml ]] || continue
    mod="$(show_file "$f" "$rev" | sed -n 's/^module[[:space:]]*=[[:space:]]*"\(.*\)"[[:space:]]*$/\1/p' | head -n1)"
    [[ "$mod" =~ ^gno\.land/r/(.+)/coo$ ]] || continue
    ns="${BASH_REMATCH[1]}"
    [[ "$f" == "contracts/r/$ns/coo/gnomod.toml" ]] ||
      die "$f declares module $mod: the directory must be contracts/r/$ns/coo"
    [[ -z "$found" ]] || die "two Coo realms: gno.land/r/$found/coo and $mod"
    found="$ns"
  done < <(list_files "$rev")
  [[ -n "$found" ]] || die "no Coo realm (contracts/r/<ns>/coo/gnomod.toml with module gno.land/r/<ns>/coo)${rev:+ at $rev}"
  valid_namespace "$found" || die "invalid namespace '$found'${rev:+ at $rev}"
  echo "$found"
}

sha256() { if command -v sha256sum >/dev/null; then sha256sum; else shasum -a 256; fi | cut -d' ' -f1; }

# digest [REV]: what a deploy publishes (package .gno files and gnomod.toml,
# no tests), with contracts/{p,r}/<ns>/ and gno.land/{p,r}/<ns>/ normalized.
digest() {
  local rev="${1:-}" ns f rel
  ns="$(namespace "$rev")"
  while IFS= read -r f; do
    case "$f" in
      *_test.gno | *_filetest.gno) continue ;;
      *.gno | */gnomod.toml) ;;
      *) continue ;;
    esac
    rel="$f"
    case "$f" in
      "contracts/p/$ns/"*) rel="p/${f#"contracts/p/$ns/"}" ;;
      "contracts/r/$ns/"*) rel="r/${f#"contracts/r/$ns/"}" ;;
    esac
    printf '== %s\n' "$rel"
    show_file "$f" "$rev" | sed -e "s#gno\\.land/\\([pr]\\)/$ns/#gno.land/\\1/~/#g"
  done < <(list_files "$rev" | LC_ALL=C sort) | sha256
}

# vectors REALM: the claim vectors of contracts/scripts/vectors for REALM.
vectors() {
  (cd "$ROOT/contracts/scripts/vectors" && go run . -realm "$1")
}

# move_dir FROM TO (relative to ROOT): through a temporary name, so that TO
# may sit inside FROM (jinoosss -> jinoosss/rc5) or FROM inside TO.
move_dir() {
  local from="$ROOT/$1" to="$ROOT/$2" tmp parent
  tmp="$(dirname "$from")/.paths-move.$$"
  mv "$from" "$tmp"
  parent="$(dirname "$from")"
  # Drop the parents FROM leaves empty (contracts/p/nym-pigeon999 of nym-pigeon999/rc2).
  while [[ "$parent" != "$ROOT/contracts/p" && "$parent" != "$ROOT/contracts/r" ]] && rmdir "$parent" 2>/dev/null; do
    parent="$(dirname "$parent")"
  done
  if [[ -e "$to" ]]; then
    mv "$tmp" "$from"
    die "$2 already exists"
  fi
  mkdir -p "$(dirname "$to")"
  mv "$tmp" "$to"
}

set_namespace() {
  local new="$1" old f old_vec new_vec ov nv oa na
  valid_namespace "$new" || die "invalid namespace '$new' (e.g. nym-coogift777, jinoosss/rc5)"
  old="$(namespace)"
  [[ "$old" != "$new" ]] || { echo "already $new"; return 0; }
  command -v go >/dev/null || die "go is needed to re-sign the claim vectors"
  # Before anything moves: the vectors signed for the old realm path, and the
  # addresses of every package path the contracts name (packages and filetest
  # PKGPATHs: tests print realm addresses, derived from the path).
  old_vec="$(vectors "gno.land/r/$old/coo")"
  new_vec="$(vectors "gno.land/r/$new/coo")"
  local old_paths=() p
  while IFS= read -r p; do old_paths+=("$p"); done < <(cd "$ROOT" &&
    grep -rhoE "gno\\.land/[pr]/$old/[a-z0-9_/]*[a-z0-9_]" contracts --include='*.gno' --include='gnomod.toml' | LC_ALL=C sort -u)
  local old_addrs new_addrs
  old_addrs="$(python3 -I "$ROOT/contracts/scripts/pkgaddr.py" "${old_paths[@]}")"
  new_addrs="$(for p in "${old_paths[@]}"; do echo "gno.land/${p:9:1}/$new/${p#gno.land/?/"$old"/}"; done |
    xargs python3 -I "$ROOT/contracts/scripts/pkgaddr.py")"

  move_dir "contracts/p/$old" "contracts/p/$new"
  move_dir "contracts/r/$old" "contracts/r/$new"

  # Package paths: the contracts (tests included) and the realm defaults of
  # the keeper, the web app and the dev scripts.
  while IFS= read -r f; do
    sed -i.paths-bak -e "s#gno\\.land/\\([pr]\\)/$old/#gno.land/\\1/$new/#g" "$ROOT/$f"
    rm -f "$ROOT/$f.paths-bak"
  done < <(cd "$ROOT" && grep -rlE "gno\\.land/[pr]/$old/" \
    contracts keeper/internal/config/config.go keeper/internal/domain/claim.go \
    web/src/config.ts web/src/lib/buildEnv.ts web/src/lib/coo.ts web/e2e web/.env.development web/.env.example 2>/dev/null |
    grep -vE '(^|/)(node_modules|\.data)/' || true)

  # Claim signatures cover the realm path: swap every vector of the old
  # realm for the same vector of the new one (signatures are written whole
  # or split in two 64-character halves).
  while IFS=' ' read -r -a ov <&3 && IFS=' ' read -r -a nv <&4; do
    [[ "${#ov[@]}" -eq 5 && "${ov[0]}" == c* ]] || continue
    [[ "${ov[0]} ${ov[1]} ${ov[2]} ${ov[3]}" == "${nv[0]} ${nv[1]} ${nv[2]} ${nv[3]}" ]] || die "vector mismatch"
    while IFS= read -r f; do
      sed -i.paths-bak -e "s/${ov[4]:0:64}/${nv[4]:0:64}/g" -e "s/${ov[4]:64}/${nv[4]:64}/g" "$ROOT/$f"
      rm -f "$ROOT/$f.paths-bak"
    done < <(cd "$ROOT" && grep -rlE "${ov[4]:0:64}|${ov[4]:64}" contracts --include='*.gno' || true)
  done 3<<<"$old_vec" 4<<<"$new_vec"

  # Package addresses (sha256 of the path) in the test expectations.
  while IFS= read -r oa <&3 && IFS= read -r na <&4; do
    while IFS= read -r f; do
      sed -i.paths-bak -e "s/$oa/$na/g" "$ROOT/$f"
      rm -f "$ROOT/$f.paths-bak"
    done < <(cd "$ROOT" && grep -rl "$oa" contracts --include='*.gno' || true)
  done 3<<<"$old_addrs" 4<<<"$new_addrs"

  [[ "$(namespace)" == "$new" ]] || die "the working tree did not end up under $new"
  if grep -rqE "gno\\.land/[pr]/$old/" "$ROOT/contracts" --include='*.gno' --include='gnomod.toml'; then
    die "contracts still name gno.land/{p,r}/$old/"
  fi
  echo "package paths: $old -> $new (gno.land/r/$new/coo)"
}

cmd="${1:-}"
case "$cmd" in
  namespace) namespace "${2:-}" ;;
  realm) echo "gno.land/r/$(namespace "${2:-}")/coo" ;;
  digest) digest "${2:-}" ;;
  set) set_namespace "${2:?set needs a namespace}" ;;
  -h | --help | "") sed -n '2,/^set -euo/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//'; [[ -n "$cmd" ]] ;;
  *) die "unknown command $cmd (see --help)" ;;
esac
