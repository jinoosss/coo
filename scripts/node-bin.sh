#!/usr/bin/env bash
# Prints the bin dir of the nvm Node to use for the web targets: the newest
# 22.x >= 22.12, else the newest >= 24. vite 8 / rolldown need node
# ^20.19 || >=22.12; on an older Node pnpm silently skips rolldown's native
# binding and `vite` fails with "Cannot find native binding".
# Prints nothing when no such Node is installed (the PATH node is used).
dir="$HOME/.nvm/versions/node"
best22="" best24=""
for v in $(ls "$dir" 2>/dev/null | sort -V); do
  IFS=. read -r maj min _ <<<"${v#v}"
  [[ "$maj" =~ ^[0-9]+$ && "$min" =~ ^[0-9]+$ ]] || continue
  if ((maj == 22 && min >= 12)); then
    best22="$v"
  elif ((maj >= 24)); then
    best24="$v"
  fi
done
pick="${best22:-$best24}"
[[ -n "$pick" && -x "$dir/$pick/bin/node" ]] && echo "$dir/$pick/bin"
exit 0
