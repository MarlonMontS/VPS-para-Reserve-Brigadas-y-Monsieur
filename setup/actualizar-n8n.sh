#!/usr/bin/env bash
# Actualización mensual de n8n. ANTES: toma un snapshot en el panel de Hostinger.
#
#   sudo bash setup/actualizar-n8n.sh
set -euo pipefail
source "$(dirname "$0")/comun.sh"
exigir_root

read -rp "¿Ya tomaste el snapshot en Hostinger? (si/no) " r
[[ "$r" == "si" ]] || error "Primero el snapshot."

CT=$(docker ps --format '{{.Names}} {{.Image}}' | awk '$2 ~ /n8n/ {print $1; exit}')
[[ -n "$CT" ]] || error "No encontré el contenedor de n8n."
DIR=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "$CT")
[[ -d "$DIR" ]] || error "No encontré la carpeta de docker compose de n8n."

info "Versión actual: $(docker exec "$CT" n8n --version 2>/dev/null || echo '?')"
cd "$DIR"
docker compose pull
docker compose up -d
sleep 10
CT=$(docker ps --format '{{.Names}} {{.Image}}' | awk '$2 ~ /n8n/ {print $1; exit}')
info "Versión nueva: $(docker exec "$CT" n8n --version 2>/dev/null || echo '?')"
docker image prune -f >/dev/null
info "Listo. Abre n8n y revisa que tus flujos sigan activos."
