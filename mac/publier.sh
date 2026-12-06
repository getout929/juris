#!/bin/zsh
# Publie une mise à jour de juris : +1 sur la version, puis envoi sur GitHub. L'app de l'utilisatrice la récupère toute seule.
set -e
cd "$(dirname "$0")/.."
node --check server.mjs
node -e 'const f="version.json",j=require("./"+f);j.version++;require("fs").writeFileSync(f,JSON.stringify(j,null,1)+"\n");console.log("version",j.version)'
git add -A
git commit -q -m "${1:-Mise à jour} (version $(node -p 'require("./version.json").version'))"
git push -q
echo "Publié."
