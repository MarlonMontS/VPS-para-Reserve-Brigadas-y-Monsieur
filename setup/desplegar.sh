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

# ffmpeg: los reels de Reserve (CODE ART) arman el video y el audio con él.
if ! command -v ffmpeg >/dev/null; then
  info "Instalando ffmpeg"
  apt-get install -yq ffmpeg >/dev/null || aviso "No pude instalar ffmpeg: los reels de Reserve no van a poder renderizarse."
fi

if [[ -f "$BASE/reserve/package.json" ]]; then
  info "Instalando dependencias de Reserve (Framer)"
  sudo -u reserve -H bash -c "cd '$BASE/reserve' && npm ci --no-audit --no-fund --omit=dev"
  # Chromium sin ventana para dibujar los carruseles (diseno.mjs). Se baja una
  # vez a ~/.cache/ms-playwright del usuario reserve; si ya está, no hace nada.
  info "Instalando Chromium para los carruseles de Reserve"
  sudo -u reserve -H bash -c "cd '$BASE/reserve' && npx --no-install playwright-core install --only-shell chromium" >/dev/null \
    || aviso "No pude instalar Chromium: los carruseles de Reserve no van a salir con diseño."
fi

# Bot de Telegram de Reserve: corre siempre como servicio. Solo arranca si ya
# hay token y chat en el .env (si no, queda instalado y apagado).
if [[ -f "$BASE/reserve/scripts/bot.mjs" ]]; then
  info "Instalando el bot de Telegram de Reserve"
  home_reserve=$(getent passwd reserve | cut -d: -f6)
  sed "s|__HOME__|$home_reserve|" "$REPO_DIR/setup/systemd/reserve-bot.service" > /etc/systemd/system/reserve-bot.service
  systemctl daemon-reload
  if grep -q '^TELEGRAM_BOT_TOKEN=.' "$BASE/reserve/.env" && grep -q '^TELEGRAM_CHAT_ID=.' "$BASE/reserve/.env"; then
    systemctl enable --quiet reserve-bot
    systemctl restart reserve-bot
    sleep 2
    systemctl is-active --quiet reserve-bot && info "Bot de Reserve encendido" || aviso "El bot de Reserve no arrancó: sudo journalctl -u reserve-bot -n 30"
  else
    aviso "Falta TELEGRAM_BOT_TOKEN o TELEGRAM_CHAT_ID en $BASE/reserve/.env: el bot queda apagado."
  fi
fi

if [[ -f "$BASE/brigadas/remotion/package.json" ]]; then
  info "Instalando dependencias de Remotion (brigadas)"
  sudo -u brigadas -H bash -c "cd '$BASE/brigadas/remotion' && npm install --no-audit --no-fund && npx remotion browser ensure"
fi
info "Despliegue terminado"
