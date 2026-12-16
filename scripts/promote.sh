#!/usr/bin/env bash
# Promotes a commit (default origin/main) to a chain branch under that
# chain's package paths. A chain branch holds the namespace deployed on its
# chain (scripts/paths.sh); the deployment repository deploys exactly what
# the branch says:
#
#   chain/dev     dev.gnoswap  jinoosss/rc<N>        contracts deployed by CI when the path changes
#   chain/onyx    onyx-1       nym-pigeon999/rc<N>   contracts deployed by CI when the path changes
#   chain/mainnet gnoland-1    nym-coogift777[/…]    contracts deployed by hand (deploy.sh);
#                                                    CI moves the keeper and web to the new path
#
#   scripts/promote.sh chain/onyx                     # keep the branch's path
#   scripts/promote.sh chain/onyx --namespace nym-pigeon999/rc3
#   scripts/promote.sh chain/dev --next               # contracts changed: next rc<N>
#   scripts/promote.sh chain/mainnet --from <commit> --push
#
# The new commit has the source commit's tree with its paths moved to the
# namespace (scripts/paths.sh set), and both the branch head and the source
# commit as parents, so the push is a fast-forward of the branch. When the
# paths need no change and the branch is behind, the branch simply moves to
# the source commit.
#
# A deployed path cannot take new code: when the contracts differ from the
# branch head (scripts/paths.sh digest) the namespace must change (--namespace
# or --next). Without --push it prints the commit and the push command.
#
#   --namespace NS   package paths for the branch (default: the branch's)
#   --next           <base>/rc<N+1> of the branch's <base>/rc<N>
#   --from REV       source commit (default origin/main)
#   --push           push the branch (git push origin <commit>:<branch>)
#   --no-test        skip the contract tests of the moved tree
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PATHS="$ROOT/scripts/paths.sh"
die() { echo "error: $*" >&2; exit 1; }

branch="" ns="" next=0 from="origin/main" push=0 test=1
while [[ $# -gt 0 ]]; do
  case "$1" in
    --namespace) ns="${2:?--namespace needs a value}"; shift 2 ;;
    --next) next=1; shift ;;
    --from) from="${2:?--from needs a commit}"; shift 2 ;;
    --push) push=1; shift ;;
    --no-test) test=0; shift ;;
    -h | --help) sed -n '2,/^set -euo/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//'; exit 0 ;;
    -*) die "unknown flag $1 (see --help)" ;;
    *) [[ -z "$branch" ]] || die "one branch only"; branch="$1"; shift ;;
  esac
done
[[ "$branch" == chain/* ]] || die "usage: promote.sh chain/<name> [--namespace NS | --next] [--from REV] [--push]"
[[ -z "$ns" || $next -eq 0 ]] || die "--namespace and --next exclude each other"

git -C "$ROOT" fetch -q origin
src="$(git -C "$ROOT" rev-parse --verify "$from^{commit}")" || die "no such commit: $from"
src_ns="$("$PATHS" namespace "$src")"
tip="$(git -C "$ROOT" rev-parse -q --verify "refs/remotes/origin/$branch^{commit}" || true)"
tip_ns=""
[[ -z "$tip" ]] || tip_ns="$("$PATHS" namespace "$tip")"

if [[ $next -eq 1 ]]; then
  [[ "$tip_ns" =~ ^(.+)/rc([0-9]+)$ ]] || die "--next needs a branch under <base>/rc<N> (origin/$branch is under '${tip_ns:-nothing}')"
  ns="${BASH_REMATCH[1]}/rc$((10#${BASH_REMATCH[2]} + 1))"
fi
ns="${ns:-${tip_ns:-$src_ns}}"

# Same code under a path already deployed from the branch: fine. New code
# under it: refused, it would claim a path that holds the old code.
if [[ -n "$tip" && "$ns" == "$tip_ns" ]] && [[ "$("$PATHS" digest "$src")" != "$("$PATHS" digest "$tip")" ]]; then
  hint="--namespace <new path>"
  [[ "$tip_ns" =~ ^(.+)/rc([0-9]+)$ ]] && hint="--next (${BASH_REMATCH[1]}/rc$((10#${BASH_REMATCH[2]} + 1)))"
  die "the contracts of $from differ from origin/$branch, whose code is deployed under $tip_ns: promote them under a new path ($hint)"
fi

work="$(mktemp -d)"
cleanup() { git -C "$ROOT" worktree remove --force "$work" >/dev/null 2>&1 || rm -rf "$work"; }
trap cleanup EXIT
git -C "$ROOT" worktree add -q --detach "$work" "$src"

if [[ "$ns" != "$src_ns" ]]; then
  # The source commit's own paths.sh moves its tree.
  "$work/scripts/paths.sh" set "$ns"
  git -C "$work" add -A
fi
if [[ $test -eq 1 ]]; then
  echo "testing the contracts under ${ns}…"
  make -C "$work/contracts" test TEST_GNOHOME="$ROOT/.data/gnohome" >"$work/.promote-test.log" 2>&1 ||
    { tail -n 40 "$work/.promote-test.log" >&2; die "contract tests failed under $ns (log above)"; }
  rm -f "$work/.promote-test.log"
fi
tree="$(git -C "$work" write-tree)"

if [[ -n "$tip" && "$tree" == "$(git -C "$ROOT" rev-parse "$tip^{tree}")" ]]; then
  echo "origin/$branch already has this tree ($ns): nothing to promote"
  exit 0
fi
short="$(git -C "$ROOT" rev-parse --short "$src")"
if [[ "$tree" == "$(git -C "$ROOT" rev-parse "$src^{tree}")" ]] &&
  { [[ -z "$tip" ]] || git -C "$ROOT" merge-base --is-ancestor "$tip" "$src"; }; then
  new="$src"
  how="fast-forward to $short"
else
  parents=()
  [[ -z "$tip" ]] || parents+=(-p "$tip")
  parents+=(-p "$src")
  new="$(git -C "$ROOT" commit-tree "$tree" "${parents[@]}" \
    -m "chore: promote $short to $branch (package paths $ns)" \
    -m "Tree of $short with the package paths moved from $src_ns to $ns (scripts/paths.sh set).")"
  how="commit $(git -C "$ROOT" rev-parse --short "$new") (tree of $short under $ns)"
fi

echo "$branch: ${tip_ns:-new branch} -> $ns ($how)"
echo "realm: gno.land/r/$ns/coo"
if [[ $push -eq 1 ]]; then
  git -C "$ROOT" push origin "$new:refs/heads/$branch"
else
  echo "push with: git push origin $new:refs/heads/$branch"
fi
