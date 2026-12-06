#!/bin/bash
# Mac : double-clique sur ce fichier pour lancer juris.
cd "$(dirname "$0")"
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v node >/dev/null 2>&1; then echo "Node.js n'est pas installé : voir INSTALLATION.txt"; read -n1; exit 1; fi
node server.mjs
