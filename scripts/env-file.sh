#!/usr/bin/env bash
# KEY=VALUE file parser shared by the deploy scripts (config/deploy*.env) and
# the laptop keeper launcher (config/dev-gnoswap.env*). Values are assigned,
# never run: the files may come from --config or be edited by hand, so nothing
# in them is executed. Source it; it defines die, config_value and
# read_env_file.
#
# Keeper profiles loaded by systemd on a server are not read with it: systemd
# keeps an inline "# comment", does not understand "export" and expands no
# $HOME. Keep such profiles to plain KEY=VALUE lines that both read the same way.

die() { echo "error: $*" >&2; exit 2; }

# config_value RAW: the value of a KEY=RAW config line, printed. RAW is
# "double quoted", 'single quoted' or a bare word, optionally followed by a
# "# comment". $HOME, ${HOME} and a leading ~ expand to the home directory;
# nothing else is expanded or executed (the file may come from --config).
config_value() {
  local raw="$1" v rest
  case "$raw" in
  \"*) v="${raw#\"}"; rest="${v#*\"}"; [[ "$v" == *\"* ]] || return 1; v="${v%%\"*}" ;;
  \'*) v="${raw#\'}"; rest="${v#*\'}"; [[ "$v" == *\'* ]] || return 1; v="${v%%\'*}" ;;
  *) v="${raw%%[[:space:]]#*}"; v="${v%"${v##*[![:space:]]}"}"; rest="" ;;
  esac
  rest="${rest#"${rest%%[![:space:]]*}"}"
  [[ -z "$rest" || "$rest" == \#* ]] || return 1
  [[ "$raw" == \'* ]] || {
    v="${v//\$\{HOME\}/$HOME}"
    v="${v//\$HOME/$HOME}"
    # shellcheck disable=SC2088 # a literal ~ is what is being matched
    [[ "$v" == "~" || "$v" == "~/"* ]] && v="$HOME${v#\~}"
    [[ "$v" =~ [\$\`\;\|\&\<\>\(\)] ]] && return 1
    [[ "$raw" == \"* || ! "$v" =~ [[:space:]] ]] || return 1
  }
  printf '%s' "$v"
}

# read_env_file FILE KEY_REGEX: parses KEY=VALUE lines (# comments, blank
# lines and a leading "export " are fine) into the arrays ENV_KEYS and
# ENV_VALS, in file order. A key that does not match KEY_REGEX (an extended
# regex for the whole key) or a value config_value refuses stops with the
# file and line.
read_env_file() {
  local f="$1" allowed="$2" line k raw v n=0
  ENV_KEYS=()
  ENV_VALS=()
  [[ -f "$f" ]] || die "config file not found: $f"
  while IFS= read -r line || [[ -n "$line" ]]; do
    n=$((n + 1))
    line="${line#"${line%%[![:space:]]*}"}"
    [[ -z "$line" || "$line" == \#* ]] && continue
    line="${line#export }"
    [[ "$line" =~ ^([A-Z_][A-Z0-9_]*)=(.*)$ ]] || die "$f:$n: expected KEY=VALUE"
    k="${BASH_REMATCH[1]}"
    raw="${BASH_REMATCH[2]}"
    [[ "$k" =~ $allowed ]] || die "$f:$n: unknown key $k"
    v="$(config_value "$raw")" ||
      die "$f:$n: bad value for $k (quote values with spaces; no \$, \`, ;, |, &, <, >, ( or ) unless 'single quoted')"
    ENV_KEYS+=("$k")
    ENV_VALS+=("$v")
  done <"$f"
  return 0
}
