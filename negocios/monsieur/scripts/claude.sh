#!/usr/bin/env bash
# Corre Claude Code sin intervención dentro de esta carpeta de negocio.
# Lo usa n8n por SSH:  /opt/negocios/monsieur/scripts/claude.sh "genera los copies de la semana"
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; source ./.env; set +a
[[ -n "${ANTHROPIC_API_KEY:-}" ]] || { echo "Falta ANTHROPIC_API_KEY en .env" >&2; exit 1; }
[[ $# -ge 1 ]] || { echo "Uso: $0 \"pedido para Claude\"" >&2; exit 1; }
mkdir -p logs
echo "[$(date -Is)] $1" >> logs/claude.log
exec "$HOME/.local/bin/claude" -p "$1" ${CLAUDE_MODEL:+--model "$CLAUDE_MODEL"}
