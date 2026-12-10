#!/usr/bin/env bash
# EROika · reconexión automática de la impresora térmica USB.
#
# El kernel puede enumerar la impresora con el descriptor roto ("config index 0
# descriptor too short") y, en ese caso, no le asigna /dev/usb/lpN: el driver
# usblp nunca se enlaza y el hub no tiene por dónde imprimir. Este helper se
# ejecuta como root (vía udev + systemd) y vuelve a enumerar el dispositivo para
# que aparezca el nodo de impresión.
#
#   sudo bash install/linux/eroika-printer-recover.sh

set -u

VENDOR_ID="${EROIKA_PRINTER_VENDOR_ID:-0483}"
PRODUCT_ID="${EROIKA_PRINTER_PRODUCT_ID:-5743}"
SYSFS_ROOT="${EROIKA_USB_SYSFS_ROOT:-/sys/bus/usb/devices}"
USB_DRIVER_ROOT="${EROIKA_USB_DRIVER_ROOT:-/sys/bus/usb/drivers/usb}"
STATE_DIR="${EROIKA_PRINTER_STATE_DIR:-/run/eroika-printer}"
MAX_ATTEMPTS="${EROIKA_PRINTER_MAX_ATTEMPTS:-3}"
BOOT_WAIT="${EROIKA_PRINTER_BOOT_WAIT:-1.2}"
NODE_TIMEOUT="${EROIKA_PRINTER_NODE_TIMEOUT:-10}"

log() {
  printf '[eroika-printer] %s\n' "$*"
}

find_device() {
  local entry vendor product
  for entry in "$SYSFS_ROOT"/*; do
    [[ -d "$entry" ]] || continue
    vendor="$(cat "$entry/idVendor" 2>/dev/null || true)"
    product="$(cat "$entry/idProduct" 2>/dev/null || true)"
    if [[ "${vendor,,}" == "${VENDOR_ID,,}" && "${product,,}" == "${PRODUCT_ID,,}" ]]; then
      printf '%s' "$(basename "$entry")"
      return 0
    fi
  done
  return 1
}

device_numbers() {
  local name="$1"
  local bus dev
  bus="$(cat "$SYSFS_ROOT/$name/busnum" 2>/dev/null || true)"
  dev="$(cat "$SYSFS_ROOT/$name/devnum" 2>/dev/null || true)"
  [[ -n "$bus" && -n "$dev" ]] || return 1
  printf '%03d/%03d' "$((10#${bus}))" "$((10#${dev}))"
}

driver_bound() {
  local name="$1" entry
  for entry in "$SYSFS_ROOT/$name":*; do
    [[ -e "$entry/driver" ]] || continue
    if [[ "$(readlink "$entry/driver" 2>/dev/null || true)" == *usblp* ]]; then
      return 0
    fi
  done
  return 1
}

printer_node_ready() {
  local node
  for node in /dev/usb/lp*; do
    [[ -e "$node" ]] && return 0
  done
  return 1
}

wait_for_node() {
  local deadline=$((SECONDS + NODE_TIMEOUT))
  while (( SECONDS < deadline )); do
    if printer_node_ready; then
      return 0
    fi
    sleep 0.2
  done
  return 1
}

write_sysfs() {
  local file="$1" value="$2"
  { printf '%s' "$value" > "$file"; } 2>/dev/null
}

reenumerate_usbreset() {
  local name="$1" numbers output
  numbers="$(device_numbers "$name")" || return 1
  command -v usbreset >/dev/null 2>&1 || return 1
  log "Reiniciando el puerto USB ${numbers}..."
  output="$(usbreset "${numbers}" 2>&1 || true)"
  if [[ "$output" == *"Permission denied"* || "$output" == *"can't open"* || "$output" == *"No such file"* ]]; then
    log "usbreset no pudo reiniciar el puerto: ${output}"
    return 1
  fi
  return 0
}

reenumerate_sysfs() {
  local name="$1"
  log "Reenumerando ${name} por sysfs..."
  write_sysfs "${USB_DRIVER_ROOT}/unbind" "$name" || return 1
  sleep 0.4
  write_sysfs "${USB_DRIVER_ROOT}/bind" "$name" || return 1
}

main() {
  mkdir -p "$STATE_DIR" 2>/dev/null || true
  sleep "$BOOT_WAIT"

  local attempts_file="$STATE_DIR/attempts"
  local name attempts

  if ! name="$(find_device)"; then
    log "La impresora ${VENDOR_ID}:${PRODUCT_ID} no está conectada; no hay nada que reconectar."
    exit 0
  fi

  if driver_bound "$name" && printer_node_ready; then
    rm -f "$attempts_file"
    exit 0
  fi

  attempts="$(cat "$attempts_file" 2>/dev/null || echo 0)"
  if (( attempts >= MAX_ATTEMPTS )); then
    log "Ya se intentaron ${attempts} reconexiones sin éxito; hace falta reiniciar físicamente la impresora."
    exit 0
  fi
  printf '%s\n' "$((attempts + 1))" > "$attempts_file"

  if ! reenumerate_usbreset "$name" && ! reenumerate_sysfs "$name"; then
    log "No se pudo reiniciar el dispositivo USB ${VENDOR_ID}:${PRODUCT_ID}."
    exit 0
  fi

  if wait_for_node; then
    log "Impresora reconectada: $(ls /dev/usb/lp* 2>/dev/null | head -1)"
    rm -f "$attempts_file"
    exit 0
  fi

  log "La impresora sigue sin puerto /dev/usb/lpN. Desenchufá y volvé a enchufar el cable USB."
}

main "$@"
