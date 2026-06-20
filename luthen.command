#!/usr/bin/env bash
# Launcher Luthen — double-cliquable depuis le Finder (macOS).
# Installe les deps si besoin, build si besoin, lance un nœud, ouvre le navigateur.
#
# Personnalisable via env :
#   LUTHEN_NAME (nom du nœud)   LUTHEN_WEB (port web)
# Exemple en ligne de commande :  LUTHEN_WEB=8082 LUTHEN_NAME=bob ./luthen.command

set -euo pipefail
cd "$(dirname "$0")"

say() { printf "\033[1;34m[luthen]\033[0m %s\n" "$*"; }
die() { printf "\033[1;31m[luthen] %s\033[0m\n" "$*"; read -r -n1 -p "Entrée pour fermer…"; exit 1; }

command -v node >/dev/null 2>&1 || die "Node.js requis — installe-le : https://nodejs.org (≥ 20)"
command -v npm  >/dev/null 2>&1 || die "npm introuvable (réinstalle Node.js)"

# Paramètres (prompt si terminal interactif, sinon défauts).
NAME="${LUTHEN_NAME:-}"
WEB="${LUTHEN_WEB:-}"
if [ -t 0 ]; then
  [ -n "$NAME" ] || { read -r -p "Nom du nœud [moi] : " NAME; }
  [ -n "$WEB" ]  || { read -r -p "Port web [8080] : " WEB; }
fi
NAME="${NAME:-moi}"
WEB="${WEB:-8080}"
P2P=$((WEB + 10))

# Dépendances + build (seulement si manquants).
[ -d node_modules ] || { say "Installation des dépendances…"; npm install; }
[ -f dist/index.js ] || { say "Compilation…"; npm run build; }

export NODE_NAME="$NAME" WEB_PORT="$WEB" P2P_PORT="$P2P" KEYS_DIR=".keys/$NAME"

say "Nœud « $NAME » — UI http://localhost:$WEB  (p2p tcp:$P2P)"
say "Ctrl-C pour arrêter."

node dist/index.js &
PID=$!
trap 'kill "$PID" 2>/dev/null || true' EXIT INT TERM

# Laisse le serveur démarrer puis ouvre le navigateur.
sleep 2
open "http://localhost:$WEB" >/dev/null 2>&1 || true

wait "$PID"
