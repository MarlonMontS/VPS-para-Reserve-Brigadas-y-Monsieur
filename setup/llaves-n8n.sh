#!/usr/bin/env bash
# Crea una llave SSH por negocio para que n8n (que vive dentro de Docker)
# entre al servidor como el usuario de ese negocio y nada más.
# La llave solo funciona desde las redes internas de Docker.
#
#   sudo bash setup/llaves-n8n.sh
set -euo pipefail
source "$(dirname "$0")/comun.sh"
exigir_root

DIR=/root/n8n-llaves
install -d -m 700 "$DIR"

# IP con la que n8n ve al servidor: la puerta de enlace de su red de Docker.
N8N_CT=$(docker ps --format '{{.Names}} {{.Image}}' 2>/dev/null | awk '$2 ~ /n8n/ {print $1; exit}' || true)
HOST_IP=""
if [[ -n "$N8N_CT" ]]; then
  NET=$(docker inspect -f '{{range $k,$v := .NetworkSettings.Networks}}{{$k}} {{end}}' "$N8N_CT" | awk '{print $1}')
  HOST_IP=$(docker network inspect -f '{{range .IPAM.Config}}{{.Gateway}}{{end}}' "$NET" 2>/dev/null || true)
fi
[[ -n "$HOST_IP" ]] || { HOST_IP="172.17.0.1"; aviso "No encontré el contenedor de n8n; uso $HOST_IP (revísalo)."; }

for n in "${NEGOCIOS[@]}"; do
  key="$DIR/$n"
  [[ -f "$key" ]] || ssh-keygen -q -t ed25519 -N "" -C "n8n-$n" -f "$key"
  home=$(getent passwd "$n" | cut -d: -f6)
  install -d -m 700 -o "$n" -g "$n" "$home/.ssh"
  line="from=\"172.16.0.0/12,127.0.0.1\",no-port-forwarding,no-agent-forwarding,no-X11-forwarding $(cat "$key.pub")"
  touch "$home/.ssh/authorized_keys"
  grep -qF "$(cat "$key.pub")" "$home/.ssh/authorized_keys" || echo "$line" >> "$home/.ssh/authorized_keys"
  chown "$n:$n" "$home/.ssh/authorized_keys"; chmod 600 "$home/.ssh/authorized_keys"
done

declare -A PREF=([reserve]=RES [brigadas]=BRI [monsieur]=MON)
cat <<MSG

Crea en n8n (Credentials → New → SSH, tipo "Private Key") estas tres:

MSG
for n in "${NEGOCIOS[@]}"; do
  echo "  ${PREF[$n]} · SSH    Host: $HOST_IP   Port: 22   Username: $n"
  echo "                 Private Key: el contenido de $DIR/$n   (sudo cat $DIR/$n)"
done
echo
aviso "Después de pegarlas en n8n borra las privadas: sudo rm $DIR/reserve $DIR/brigadas $DIR/monsieur"
