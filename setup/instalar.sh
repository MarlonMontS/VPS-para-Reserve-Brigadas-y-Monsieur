#!/usr/bin/env bash
# Paso 2 y 4 del plan: deja el VPS seguro y con la estructura por negocio.
# Se puede correr varias veces sin romper nada.
#
#   sudo bash setup/instalar.sh
#
# Antes de correrlo: agrega tu llave SSH en el panel de Hostinger (queda en
# /root/.ssh/authorized_keys) y toma un snapshot.
set -euo pipefail
source "$(dirname "$0")/comun.sh"
exigir_root

# ---------------------------------------------------------------- paquetes
info "Instalando paquetes del sistema"
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -yq ufw fail2ban unattended-upgrades rsync jq curl git ca-certificates rclone acl \
  libnss3 libdbus-1-3 libatk1.0-0 libgbm-dev libasound2t64 libxrandr2 libxkbcommon-dev \
  libxfixes3 libxcomposite1 libxdamage1 libatk-bridge2.0-0 libpango-1.0-0 libcairo2 libcups2 \
  fonts-noto-color-emoji fonts-liberation

if ! command -v node >/dev/null || (( $(node -p 'process.versions.node.split(".")[0]') < 20 )); then
  info "Instalando Node.js 22 (lo usan los scripts y Remotion)"
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -yq nodejs
fi

# ----------------------------------------------------------- usuario admin
if ! id "$ADMIN_USER" >/dev/null 2>&1; then
  info "Creando usuario $ADMIN_USER con sudo"
  adduser --disabled-password --gecos "" "$ADMIN_USER"
  usermod -aG sudo "$ADMIN_USER"
  aviso "Ponle contraseña (la pide sudo):  passwd $ADMIN_USER"
fi
ADMIN_HOME=$(getent passwd "$ADMIN_USER" | cut -d: -f6)
install -d -m 700 -o "$ADMIN_USER" -g "$ADMIN_USER" "$ADMIN_HOME/.ssh"
if [[ -s /root/.ssh/authorized_keys && ! -s "$ADMIN_HOME/.ssh/authorized_keys" ]]; then
  info "Copiando tu llave SSH de root a $ADMIN_USER"
  install -m 600 -o "$ADMIN_USER" -g "$ADMIN_USER" /root/.ssh/authorized_keys "$ADMIN_HOME/.ssh/authorized_keys"
fi

# ---------------------------------------------- un usuario por negocio
# Cada negocio corre con su propio usuario de Linux: un script de Reserve
# no puede leer el .env de Brigadas aunque quiera.
install -d -m 755 "$BASE"
for n in "${NEGOCIOS[@]}"; do
  if ! id "$n" >/dev/null 2>&1; then
    info "Creando usuario del negocio: $n"
    adduser --disabled-password --gecos "Negocio $n" "$n"
    usermod -p "*" "$n"   # sin contraseña, pero no bloqueado: entra solo con llave
  fi
  usermod -aG "$n" "$ADMIN_USER"          # tú entras a todas las carpetas
  install -d -m 2770 -o "$n" -g "$n" "$BASE/$n"
  # Lo que se cree adentro queda editable por el grupo (o sea, por ti).
  setfacl -R -m g::rwX -d -m g::rwX "$BASE/$n"
done

# ------------------------------------------------------------------- SSH
if [[ -s "$ADMIN_HOME/.ssh/authorized_keys" ]]; then
  info "Endureciendo SSH: solo llaves, sin root"
  cat > /etc/ssh/sshd_config.d/10-endurecer.conf <<CONF
PermitRootLogin no
PasswordAuthentication no
KbdInteractiveAuthentication no
AllowUsers $ADMIN_USER ${NEGOCIOS[*]}
CONF
  sshd -t && systemctl reload ssh
else
  aviso "No hay llave SSH para $ADMIN_USER. NO se desactivó la contraseña ni root."
  aviso "Agrega tu llave en el panel de Hostinger y vuelve a correr este script."
fi

# --------------------------------------------------------------- firewall
info "Firewall: solo 22, 80 y 443"
ufw default deny incoming >/dev/null
ufw default allow outgoing >/dev/null
ufw allow 22/tcp >/dev/null
ufw allow 80/tcp >/dev/null
ufw allow 443/tcp >/dev/null
ufw --force enable >/dev/null

# fail2ban: bloquea IPs que adivinan contraseñas, pero nunca a los contenedores
# de Docker (n8n entra por SSH desde ahí).
cat > /etc/fail2ban/jail.d/10-negocios.local <<'CONF'
[DEFAULT]
ignoreip = 127.0.0.1/8 ::1 172.16.0.0/12
[sshd]
enabled = true
CONF
systemctl enable --now fail2ban >/dev/null
systemctl restart fail2ban

info "Activando actualizaciones de seguridad automáticas"
dpkg-reconfigure -f noninteractive unattended-upgrades

# ----------------------------------------------------------- Claude Code
for u in "$ADMIN_USER" "${NEGOCIOS[@]}"; do
  home=$(getent passwd "$u" | cut -d: -f6)
  if [[ ! -x "$home/.local/bin/claude" ]]; then
    info "Instalando Claude Code para $u"
    sudo -u "$u" -H bash -c 'cd ~ && curl -fsSL https://claude.ai/install.sh | bash' || aviso "Falló la instalación para $u"
  fi
done

# --------------------------------------------- copiar carpetas de negocio
bash "$(dirname "$0")/desplegar.sh"

info "Listo. Siguiente: sudo bash setup/llaves-n8n.sh"
