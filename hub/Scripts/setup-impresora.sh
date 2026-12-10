#!/usr/bin/env bash
# EROika · configuración de la impresora térmica local (USB plug and play)
#
#   bash Scripts/setup-impresora.sh diagnostico   # estado actual (sin sudo)
#   bash Scripts/setup-impresora.sh instalar     # regla udev + grupo lp (pide sudo)
#   bash Scripts/setup-impresora.sh reconectar   # reconecta la impresora ahora (pide sudo)
#
# Objetivo: que el hub escriba los tickets ESC/POS directo en /dev/usb/lpN,
# sin pasar por la cola de CUPS (impresión inmediata, ~100 ms).

set -u

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
PRINTER_NAME="${EROIKA_PRINTER:-POS-80C}"
VENDOR_ID="${EROIKA_PRINTER_VENDOR_ID:-0483}"
PRODUCT_ID="${EROIKA_PRINTER_PRODUCT_ID:-5743}"
UDEV_RULE="/etc/udev/rules.d/99-eroika-printer.rules"
RECOVER_SCRIPT="$PROJECT_DIR/install/linux/eroika-printer-recover.sh"
TARGET_USER="${SUDO_USER:-${USER:-omar}}"

usb_present() {
  lsusb | grep -qiE "${VENDOR_ID}:${PRODUCT_ID}"
}

driver_bound() {
  local entry
  for entry in /sys/bus/usb/devices/*; do
    [[ -d "$entry" ]] || continue
    [[ -e "$entry/driver" ]] || continue
    if [[ "$(readlink "$entry/driver" 2>/dev/null || true)" == *usblp* ]]; then
      return 0
    fi
  done
  return 1
}

diagnostic() {
  echo "=== EROika · diagnóstico de impresora térmica ==="
  echo "Impresora esperada: ${PRINTER_NAME} (USB ${VENDOR_ID}:${PRODUCT_ID})"
  echo

  echo "-- Dispositivos USB --"
  lsusb | grep -iE "${VENDOR_ID}|${PRODUCT_ID}|printer|thermal" || echo "  (la impresora no aparece en lsusb)"
  echo

  echo "-- Nodos de impresión --"
  if ls /dev/usb/lp* >/dev/null 2>&1; then
    ls -l /dev/usb/lp*
  else
    echo "  NO existe /dev/usb/lp*  →  el kernel no enumeró la impresora"
  fi
  ls -l /dev/ttyUSB* /dev/ttyACM* 2>/dev/null || true
  echo

  if usb_present && ! ls /dev/usb/lp* >/dev/null 2>&1; then
    if driver_bound; then
      echo "  La impresora está conectada y el driver usblp está enlazado, pero falta /dev/usb/lpN."
    else
      echo "  ATENCIÓN: la impresora USB está conectada pero SIN driver usblp (el kernel la"
      echo "  enumeró con el descriptor roto). Se arregla con:"
      echo "      sudo bash Scripts/setup-impresora.sh reconectar"
    fi
  fi
  echo

  echo "-- Permisos del hub --"
  if id -nG "${TARGET_USER}" | tr ' ' '\n' | grep -qx lp; then
    echo "  ${TARGET_USER} pertenece al grupo lp"
  else
    echo "  ${TARGET_USER} NO pertenece al grupo lp (o no reiniciaste la sesión)"
  fi
  echo

  echo "-- CUPS (respaldo) --"
  lpstat -p -v 2>/dev/null || true
  echo

  if ls /dev/usb/lp* >/dev/null 2>&1; then
    echo "Listo: el hub imprimirá directo por USB."
  else
    cat <<'MSG'
Falta enumerar la impresora. Pasos:
  1) Apagá la impresora (interruptor) y volvé a encenderla.
  2) Desenchufá y volvé a enchufar el cable USB (preferible un puerto USB 2.0
     de la placa, sin hub). Si sigue igual, probá otro cable: muchos cargadores
     no transmiten datos.
  3) Repetí: bash Scripts/setup-impresora.sh diagnostico
MSG
  fi
}

install() {
  echo "=== EROika · preparando la impresora local ==="
  sudo -v || { echo "Se necesita sudo para dar permisos de impresión."; exit 1; }

  if ! id -nG "${TARGET_USER}" | tr ' ' '\n' | grep -qx lp; then
    echo "1/2) Agregando ${TARGET_USER} al grupo lp (permiso de impresión)..."
    sudo usermod -aG lp "${TARGET_USER}"
  else
    echo "1/2) ${TARGET_USER} ya pertenece al grupo lp."
  fi

  echo "2/2) Verificando el nodo de la impresora..."
  sudo udevadm control --reload-rules
  sudo udevadm trigger --subsystem-match=usb || true

  local cups_usb="/usr/lib/cups/backend/usb"
  local cups_usb_ok="/usr/lib/cups/backend-available/usb"
  if [[ -f "${cups_usb}" && ! -L "${cups_usb}" && -f "${cups_usb_ok}" ]]; then
    echo "     Apartando el backend usb obsoleto de CUPS (imprimía en blanco)..."
    sudo mv "${cups_usb}" "${cups_usb}.obsoleto"
    sudo systemctl restart cups 2>/dev/null || true
  fi

  echo
  echo "Listo. Ahora:"
  echo "  1) Reiniciá el hub:  bash Scripts/iniciar-hub.sh"
  echo "  2) Probá:            bash Scripts/probar-impresora.sh"
}

reset_usb() {
  echo "=== EROika · reiniciando la conexión USB de la impresora ==="
  local line bus device
  line="$(lsusb | grep -iE "${VENDOR_ID}:${PRODUCT_ID}" | head -1)"
  if [[ -z "${line}" ]]; then
    echo "No se encontró el dispositivo USB ${VENDOR_ID}:${PRODUCT_ID}."
    echo "Probá apagar y encender la impresora, o desconectar/reconectar el cable."
    exit 1
  fi
  bus="$(echo "${line}" | sed -E 's/^Bus ([0-9]+) Device ([0-9]+).*/\1/')"
  device="$(echo "${line}" | sed -E 's/^Bus ([0-9]+) Device ([0-9]+).*/\2/')"
  local target
  target="$(printf '%03d/%03d' "$((10#${bus}))" "$((10#${device}))")"
  echo "Dispositivo: ${target} (${line})"
  sudo -v || { echo "Se necesita sudo para reiniciar el dispositivo USB."; exit 1; }
  sudo usbreset "${target}"
  sleep 3
  echo
  diagnostic
}

reconnect() {
  echo "=== EROika · reconectando la impresora térmica ==="
  if [[ ! -f "$RECOVER_SCRIPT" ]]; then
    echo "No se encontró el helper de reconexión: $RECOVER_SCRIPT"
    exit 1
  fi
  sudo -v || { echo "Se necesita sudo para reiniciar el dispositivo USB."; exit 1; }
  sudo env EROIKA_PRINTER_VENDOR_ID="$VENDOR_ID" EROIKA_PRINTER_PRODUCT_ID="$PRODUCT_ID" bash "$RECOVER_SCRIPT"
  echo
  diagnostic
}

case "${1:-diagnostico}" in
  instalar|install) install ;;
  reconectar|reconnect) reconnect ;;
  reset|reiniciar) reset_usb ;;
  diagnostico|diagnostic|status) diagnostic ;;
  *) echo "Uso: bash Scripts/setup-impresora.sh [diagnostico|instalar|reconectar|reset]"; exit 1 ;;
esac
