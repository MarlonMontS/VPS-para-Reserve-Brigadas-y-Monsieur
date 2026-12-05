#!/usr/bin/env bash
# Copia el código de este repo a /opt/negocios sin tocar los .env, los clips
# ni los videos ya hechos. Úsalo cada vez que hagas "git pull".
#
#   sudo bash setup/desplegar.sh
set -euo pipefail
source "$(dirname "$0")/comun.sh"
exigir_root

for n in "${NEGOCIOS[@]}"; do
  info "Desplegando $n"
  install -d -m 2770 -o "$n" -g "$n" "$BASE/$n"
  rsync -a \
    --exclude '.env' --exclude 'node_modules/' --exclude 'logs/' \
    --exclude 'clips/*' --exclude 'listos/*' --exclude 'public/clips/' \
    "$REPO_DIR/negocios/$n/" "$BASE/$n/"
  if [[ ! -f "$BASE/$n/.env" ]]; then
    cp "$BASE/$n/.env.example" "$BASE/$n/.env"
    aviso "Creé $BASE/$n/.env desde la plantilla: llénalo con las llaves de $n."
  fi
  install -d "$BASE/$n/logs"
  chown -R "$n:$n" "$BASE/$n"
  find "$BASE/$n/scripts" -type f -name '*.sh' -exec chmod 750 {} +
  # El .env: lo lee el negocio y tú (grupo); nadie más.
  chmod 640 "$BASE/$n/.env"
done

if [[ -f "$BASE/reserve/package.json" ]]; then
  info "Instalando dependencias de Reserve (Framer)"
  sudo -u reserve -H bash -c "cd '$BASE/reserve' && npm ci --no-audit --no-fund --omit=dev"
fi

if [[ -f "$BASE/brigadas/remotion/package.json" ]]; then
  info "Instalando dependencias de Remotion (brigadas)"
  sudo -u brigadas -H bash -c "cd '$BASE/brigadas/remotion' && npm install --no-audit --no-fund && npx remotion browser ensure"
fi
info "Despliegue terminado"
