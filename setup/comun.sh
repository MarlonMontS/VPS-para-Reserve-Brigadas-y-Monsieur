# shellcheck shell=bash disable=SC2034
# Valores compartidos por los scripts de setup. Se carga con "source".
ADMIN_USER="${ADMIN_USER:-marlon}"
NEGOCIOS=(reserve brigadas monsieur)
BASE=/opt/negocios
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

info()  { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
aviso() { printf '\033[1;33m[!]\033[0m %s\n' "$*"; }
error() { printf '\033[1;31m[x]\033[0m %s\n' "$*" >&2; exit 1; }

exigir_root() { [[ $EUID -eq 0 ]] || error "Corre este script con sudo."; }
