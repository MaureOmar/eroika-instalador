#!/usr/bin/env bash
# EROika · desinstalador de Linux.
# Uso: sudo bash install/linux/desinstalar.sh [--datos] [--raiz RUTA]

set -Eeuo pipefail

INSTALL_ROOT="/opt/eroika"
SERVICE_NAME="eroika-hub"
PRINT_GROUP="eroika"
REMOVE_DATA=0

log() { printf '\033[0;36m[EROika]\033[0m %s\n' "$*"; }
warn() { printf '\033[0;33m[aviso]\033[0m %s\n' "$*" >&2; }
die() { printf '\033[0;31m[error]\033[0m %s\n' "$*" >&2; exit 1; }

while [[ $# -gt 0 ]]; do
  case "$1" in
    --datos) REMOVE_DATA=1; shift ;;
    --raiz) INSTALL_ROOT="$2"; shift 2 ;;
    -h|--help) sed -n '2,3p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "Opción desconocida: $1" ;;
  esac
done

[[ "${EUID}" -eq 0 ]] || die "Ejecutá el desinstalador con sudo."
[[ "$INSTALL_ROOT" == /* && "$INSTALL_ROOT" != "/" ]] || die "La carpeta de instalación no es válida: $INSTALL_ROOT"

if systemctl list-unit-files "${SERVICE_NAME}.service" >/dev/null 2>&1; then
  systemctl disable --now "$SERVICE_NAME" >/dev/null 2>&1 || true
  rm -f "/etc/systemd/system/${SERVICE_NAME}.service"
  systemctl daemon-reload
  log "Servicio ${SERVICE_NAME} eliminado."
fi

if systemctl list-unit-files "eroika-printer-recover.service" >/dev/null 2>&1; then
  systemctl stop "eroika-printer-recover.service" >/dev/null 2>&1 || true
  rm -f /etc/systemd/system/eroika-printer-recover.service
  systemctl daemon-reload
  log "Servicio de reconexión de impresora eliminado."
fi
rm -f /usr/local/bin/eroika-printer-recover
rm -rf /run/eroika-printer

rm -f /etc/udev/rules.d/99-eroika-printer.rules
udevadm control --reload-rules >/dev/null 2>&1 || true
log "Regla udev eliminada."

rm -f /usr/local/bin/eroika /usr/share/applications/eroika.desktop /usr/share/icons/hicolor/scalable/apps/eroika.svg
command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database /usr/share/applications >/dev/null 2>&1 || true
log "Acceso directo eliminado."

if [[ "$REMOVE_DATA" == "1" ]]; then
  rm -rf "$INSTALL_ROOT"
  log "Se borró $INSTALL_ROOT (incluidos los datos)."
else
  rm -rf "$INSTALL_ROOT/node" "$INSTALL_ROOT/caja" "$INSTALL_ROOT/stock"
  log "Se borró el software; los datos quedaron en $INSTALL_ROOT/eroika-local-hub/data."
fi

if getent group "$PRINT_GROUP" >/dev/null 2>&1; then
  groupdel "$PRINT_GROUP" >/dev/null 2>&1 || warn "No se pudo borrar el grupo $PRINT_GROUP."
fi

log "EROika quedó desinstalado."
