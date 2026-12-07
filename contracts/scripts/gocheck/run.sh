#!/usr/bin/env bash
# Go linters and Go coverage over Gno packages (see gocheck.py).
#   run.sh lint  [dirs...]           golangci-lint findings, mapped to .gno paths
#   run.sh cover [--no-fail] [dirs...]  per-package / per-function coverage;
#                                    fails if a contracts/p package is < 100%
# dirs default to contracts/p and contracts/r (every gnomod.toml below them).
set -euo pipefail
export PATH="$HOME/go/bin:$PATH"
exec python3 -I "$(cd "$(dirname "$0")" && pwd)/gocheck.py" "$@"
