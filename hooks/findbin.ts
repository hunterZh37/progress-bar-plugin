// Finding a command (codex, claude) from a session whose PATH is short. Claude Code started from the Dock, an IDE or
// launchd gets a PATH like /usr/bin:/bin, without the folders a terminal's shell adds (nvm, volta, fnm, mise, bun,
// npm's global folder, Homebrew). A command installed there would not be found, and the meter it feeds stayed blank.
//
// FIND_BIN_SH is shell text that defines `pb_need NAME CACHE DIAG`. It looks for NAME in this order and stops at the
// first hit: the PATH, the path saved in CACHE by an earlier find, the usual per-user install folders (newest nvm and
// fnm node first), then the person's login shell (5 seconds at most). The folder it was found in goes first on the
// PATH, so a script with `#!/usr/bin/env node` (an npm install) runs with the node beside it. A script whose node is
// still missing gets one found the same way. The hit is saved in CACHE. No hit: DIAG gets
// {"at":<ms>,"error":"<name> not found","path":"<PATH>"} and the shell exits 127. Nothing is printed.
export const FIND_BIN_SH = String.raw`
pb_ver_dirs() {
  for d in "$@"; do
    [ -d "$d" ] || continue
    v=$(printf '%s' "$d" | sed -n 's|.*/v\([0-9][0-9.]*\)/.*|\1|p')
    [ -n "$v" ] || v=0
    printf '%s\t%s\n' "$v" "$d"
  done | sort -t. -k1,1nr -k2,2nr -k3,3nr | cut -f2-
}
pb_dirs() {
  [ -n "$NVM_BIN" ] && printf '%s\n' "$NVM_BIN"
  nv=$NVM_DIR; [ -n "$nv" ] || nv="$HOME/.nvm"
  pb_ver_dirs "$nv"/versions/node/v*/bin
  [ -n "$VOLTA_HOME" ] && printf '%s\n' "$VOLTA_HOME/bin"
  printf '%s\n' "$HOME/.volta/bin"
  for f in "$FNM_DIR" "$HOME/.local/share/fnm" "$HOME/Library/Application Support/fnm" "$HOME/.fnm"; do
    [ -n "$f" ] && [ -d "$f" ] || continue
    printf '%s\n' "$f/aliases/default/bin"
    pb_ver_dirs "$f"/node-versions/v*/installation/bin
  done
  [ -n "$ASDF_DATA_DIR" ] && printf '%s\n' "$ASDF_DATA_DIR/shims"
  [ -n "$PNPM_HOME" ] && printf '%s\n' "$PNPM_HOME"
  printf '%s\n' "$HOME/.local/share/mise/shims" "$HOME/.asdf/shims" "$HOME/.bun/bin" "$HOME/.npm-global/bin" \
    "$HOME/.npm/bin" "$HOME/Library/pnpm" "$HOME/.local/share/pnpm" "$HOME/.yarn/bin" "$HOME/.local/bin" \
    "$HOME/.claude/local" /opt/homebrew/bin /usr/local/bin /home/linuxbrew/.linuxbrew/bin
}
pb_abs() { case $1 in /*) [ -f "$1" ] && [ -x "$1" ];; *) return 1;; esac; }
pb_login() {
  case $SHELL in /*) [ -x "$SHELL" ] || return 1;; *) return 1;; esac
  t=$(mktemp) || return 1
  ( exec "$SHELL" -lc 'command -v "$0"' "$1" </dev/null >"$t" 2>/dev/null ) & p=$!
  ( sleep 5; kill "$p" 2>/dev/null ) >/dev/null 2>&1 & k=$!
  wait "$p" 2>/dev/null
  kill "$k" 2>/dev/null
  r=$(grep '^/' "$t" | tail -n 1); rm -f "$t"
  pb_abs "$r" && printf '%s\n' "$r"
}
pb_find() {
  p=$(command -v "$1" 2>/dev/null) && pb_abs "$p" && { printf '%s\n' "$p"; return 0; }
  if [ -n "$2" ] && [ -r "$2" ]; then p=$(head -n 1 "$2"); pb_abs "$p" && { printf '%s\n' "$p"; return 0; }; fi
  p=$(pb_dirs | while IFS= read -r d; do [ -n "$d" ] && pb_abs "$d/$1" && { printf '%s\n' "$d/$1"; break; }; done)
  [ -n "$p" ] && { printf '%s\n' "$p"; return 0; }
  pb_login "$1"
}
pb_need() {
  b=$(pb_find "$1" "$2" 2>/dev/null)
  if [ -z "$b" ]; then
    [ -n "$3" ] && printf '{"at":%s000,"error":"%s not found","path":"%s"}\n' "$(date +%s)" "$1" "$(printf '%s' "$PATH" | tr -d '"\\')" >"$3" 2>/dev/null
    exit 127
  fi
  PATH="$(dirname "$b"):$PATH"; export PATH
  if [ -n "$2" ] && [ "$(head -n 1 "$2" 2>/dev/null)" != "$b" ]; then printf '%s\n' "$b" >"$2" 2>/dev/null; fi
  if head -c 128 "$b" 2>/dev/null | head -n 1 | grep -q '^#!.*node' && ! command -v node >/dev/null 2>&1; then
    n=$(pb_find node "") && { PATH="$PATH:$(dirname "$n")"; export PATH; }
  fi
}
`.trim()
