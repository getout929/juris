#!/bin/zsh
# Lanceur de juris : démarre la version la plus récente de l'app ; si elle ne démarre pas, revient à la précédente.
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
command -v node >/dev/null || exit 3
command -v claude >/dev/null || exit 4
RES="$(cd "$(dirname "$0")" && pwd)"
SUP="${JURIS_SUP:-$HOME/Library/Application Support/juris}"
APP="$SUP/app"
export JURIS_NO_OPEN=1 JURIS_DATA="${JURIS_DATA:-$HOME/Documents/juris}" JURIS_WORK="$SUP" JURIS_APPDIR="$APP" JURIS_SEED="$RES/seed.json"
# action rapide du Finder « Ranger avec juris » (clic droit sur un fichier) : installée ou mise à jour au lancement
WF="$RES/Ranger avec juris.workflow"; DST="$HOME/Library/Services/Ranger avec juris.workflow"
if [ -d "$WF" ] && ! cmp -s "$WF/Contents/document.wflow" "$DST/Contents/document.wflow" 2>/dev/null; then
  mkdir -p "$HOME/Library/Services"; rm -rf "$DST"; cp -R "$WF" "$DST"; /System/Library/CoreServices/pbs -update >/dev/null 2>&1 || true
fi
ver(){ node -e 'try{console.log(require(process.argv[1]).version||0)}catch(e){console.log(0)}' "$1/version.json"; }
pick(){ if [ -f "$APP/server.mjs" ] && [ "$(ver "$APP")" -ge "$(ver "$RES/web")" ]; then echo "$APP"; else echo "$RES/web"; fi; }
up(){ curl -s -o /dev/null --max-time 1 http://localhost:4321/api/version; }
start(){ (cd "$1" && nohup node server.mjs > "${TMPDIR:-/tmp}/juris.log" 2>&1 &); for i in $(seq 1 25); do sleep 0.3; up && return 0; done; return 1; }
DIR="$(pick)"
if up; then
  RUN=$(curl -s --max-time 1 http://localhost:4321/api/version | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{console.log(JSON.parse(s).version||0)}catch(e){console.log(0)}})')
  [ "$RUN" = "$(ver "$DIR")" ] && exit 0
  pkill -f "node server.mjs"; sleep 0.6   # une nouvelle version est prête : on redémarre dessus
fi
start "$DIR" && exit 0
pkill -f "node server.mjs"; sleep 0.3
if [ "$DIR" = "$APP" ]; then
  rm -rf "$APP.broken"; mv "$APP" "$APP.broken"
  if [ -d "$APP.prev" ]; then mv "$APP.prev" "$APP"; start "$APP" && exit 0; pkill -f "node server.mjs"; sleep 0.3; fi
  start "$RES/web" && exit 0
fi
exit 5
