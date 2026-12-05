#!/usr/bin/env bash
# BRI · Videos diarios: baja de Drive los clips del día, renderiza los videos
# con Remotion y sube el resultado a Drive.
#
#   scripts/videos-dia.sh 2026-12-05
#   scripts/videos-dia.sh            # hoy (hora de CDMX)
#
# Drive se usa con rclone (configúralo una vez como usuario brigadas: ver docs).
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; source ./.env; set +a

FECHA="${1:-$(TZ=America/Mexico_City date +%F)}"
[[ "$FECHA" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || { echo "Fecha inválida: $FECHA" >&2; exit 1; }
REMOTO="${BRI_RCLONE_REMOTO:-drive}"
CLIPS_DRIVE="${BRI_DRIVE_CLIPS:-Brigadas/Clips}"
LISTOS_DRIVE="${BRI_DRIVE_LISTOS:-Brigadas/Listos}"
mkdir -p logs clips listos
LOG="logs/videos-$FECHA.log"
trap 'echo "Falló. Últimas líneas de $LOG:" >&2; tail -n 15 "$LOG" >&2' ERR

{
  echo "[$(date -Is)] Bajando clips de $FECHA"
  rclone copy "$REMOTO:$CLIPS_DRIVE" clips/ --include "${FECHA}_*"
  echo "[$(date -Is)] Renderizando"
} >>"$LOG" 2>&1

RESULTADO=$(cd remotion && node render.mjs "$FECHA" --si-completo 2>>"../$LOG")
if [[ "$(echo "$RESULTADO" | jq -r .completo)" != "true" ]]; then
  echo "$RESULTADO" | jq -c '{ok, fecha, completo, faltan}'   # aún no llegan todos los clips
  exit 0
fi

echo "[$(date -Is)] Subiendo a Drive" >>"$LOG"
rclone copy "listos/$FECHA" "$REMOTO:$LISTOS_DRIVE/$FECHA" >>"$LOG" 2>&1

# Limpieza: los clips y videos de hace más de 7 días ya están en Drive.
find clips -type f -mtime +7 -delete
find listos -mindepth 1 -maxdepth 1 -type d -mtime +7 -exec rm -rf {} +

echo "$RESULTADO" | jq -c --arg d "$LISTOS_DRIVE/$FECHA" '{ok, fecha, completo, total: (.videos|length), carpeta_drive: $d}'
