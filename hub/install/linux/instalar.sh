#!/usr/bin/env bash
# EROika · instalador para Linux (systemd).
# Instala el hub local, las apps compiladas y el acceso de la impresora térmica.
# Uso: sudo bash install/linux/instalar.sh [--caja RUTA] [--stock RUTA] [--probar] [--sin-apps] [--sin-node] [--raiz RUTA]

set -Eeuo pipefail

ORIGINAL_ARGS=("$@")
SCRIPT_PATH="$(readlink -f "${BASH_SOURCE[0]}")"
SCRIPT_DIR="$(dirname "$SCRIPT_PATH")"
HUB_SOURCE="$(cd "$SCRIPT_DIR/../.." && pwd)"
WORKSPACE="$(dirname "$HUB_SOURCE")"

INSTALL_ROOT="/opt/eroika"
SERVICE_NAME="eroika-hub"
PRINT_GROUP="eroika"
PRINTER_VENDOR_ID="0483"
PRINTER_PRODUCT_ID="5743"
SETTLE_MS="400"
HUB_PORT="8787"
NODE_BIN=""
CAJA_SOURCE=""
STOCK_SOURCE=""
BUILD_APPS=1
PRINT_TEST=0
USE_SYSTEM_NODE=0
TARGET_USER=""

log() { printf '\033[0;36m[EROika]\033[0m %s\n' "$*"; }
step() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
warn() { printf '\033[0;33m[aviso]\033[0m %s\n' "$*" >&2; }
die() { printf '\033[0;31m[error]\033[0m %s\n' "$*" >&2; exit 1; }

usage() {
  sed -n '2,4p' "$SCRIPT_PATH" | sed 's/^# \{0,1\}//'
  cat <<'EOF'

Opciones:
  --caja RUTA    Carpeta de la app de Caja (por defecto: se busca junto al hub)
  --stock RUTA   Carpeta de la app de Stock (por defecto: se busca junto al hub)
  --sin-apps     Instala solo el hub y la impresora (no compila las apps web)
  --sin-node     Usa el Node ya instalado en el sistema en vez de descargar uno
  --probar       Imprime un ticket de prueba al terminar
  --raiz RUTA    Carpeta de instalación (por defecto: /opt/eroika)
EOF
}

main() {


  while [[ $# -gt 0 ]]; do
    case "$1" in
      --caja) CAJA_SOURCE="$2"; shift 2 ;;
      --stock) STOCK_SOURCE="$2"; shift 2 ;;
      --sin-apps) BUILD_APPS=0; shift ;;
      --sin-node) USE_SYSTEM_NODE=1; shift ;;
      --probar) PRINT_TEST=1; shift ;;
      --raiz) INSTALL_ROOT="$2"; shift 2 ;;
      -h|--help) usage; exit 0 ;;
      *) die "Opción desconocida: $1" ;;
    esac
  done

  if [[ "${EUID}" -ne 0 ]]; then
    command -v sudo >/dev/null 2>&1 || die "Necesitás sudo para instalar EROika."
    log "Se requieren permisos de administrador..."
    exec sudo -- "$SCRIPT_PATH" ${ORIGINAL_ARGS[@]+"${ORIGINAL_ARGS[@]}"}
  fi

  TARGET_USER="${SUDO_USER:-}"
  [[ -n "$TARGET_USER" ]] || TARGET_USER="$(logname 2>/dev/null || true)"
  [[ -n "$TARGET_USER" && "$TARGET_USER" != "root" ]] || die "Ejecutá el instalador con sudo desde tu usuario normal."

  [[ "$INSTALL_ROOT" == /* && "$INSTALL_ROOT" != "/" ]] || die "La carpeta de instalación no es válida: $INSTALL_ROOT"
  [[ -d /run/systemd/system ]] || die "Este instalador necesita systemd (Ubuntu/Debian/Fedora/Arch con systemd)."
  for command in curl tar xz install; do
    command -v "$command" >/dev/null 2>&1 || die "Falta el comando '$command' en el sistema."
  done

  step "Instalación de EROika"
  log "Usuario del sistema: $TARGET_USER"
  log "Carpeta de instalación: $INSTALL_ROOT"

  detect_sources
  install_node
  install_printer_recovery
  install_group_and_udev
  install_hub

  if [[ "$BUILD_APPS" == "1" ]]; then
    build_app "$CAJA_SOURCE" "la app de Caja" "$INSTALL_ROOT/caja"
    build_app "$STOCK_SOURCE" "la app de Stock" "$INSTALL_ROOT/stock"
  else
    log "Se omitió la compilación de las apps web (--sin-apps)."
  fi

  install_service
  install_desktop
  verify

  printf '\n\033[1;32mListo.\033[0m EROika quedó instalado y arranca solo al encender la compu.\n'
  cat <<EOF
Abrir EROika:        ícono "EROika" del escritorio, o  http://127.0.0.1:${HUB_PORT}/
Estado del servicio:  systemctl status ${SERVICE_NAME}
Logs:                 journalctl -u ${SERVICE_NAME} -f
Desinstalar:          sudo bash ${INSTALL_ROOT}/eroika-local-hub/install/linux/desinstalar.sh
EOF
  printf '\n'
}

detect_sources() {
  if [[ -z "$CAJA_SOURCE" ]]; then
    for candidate in "$WORKSPACE/Gestor Caja minorista Accesorios" "$WORKSPACE/gestor-caja-minorista-accesorios"; do
      if [[ -f "$candidate/package.json" ]]; then CAJA_SOURCE="$candidate"; break; fi
    done
  fi
  if [[ -z "$STOCK_SOURCE" ]]; then
    for candidate in "$WORKSPACE/Proyecto Gestor Stock Minorista Accesorios/frontend" "$WORKSPACE/eroika-stock-admin"; do
      if [[ -f "$candidate/package.json" ]]; then STOCK_SOURCE="$candidate"; break; fi
    done
  fi
}

detect_lts_version() {
  local index version
  index="$(curl -fsSL --max-time 40 https://nodejs.org/dist/index.json 2>/dev/null)" || return 1
  if command -v python3 >/dev/null 2>&1; then
    version="$(printf '%s' "$index" | python3 -c 'import json,sys
data = json.load(sys.stdin)
versions = [entry["version"] for entry in data if entry.get("lts")]
print(versions[0] if versions else "")' 2>/dev/null)" || version=""
  else
    version="$(printf '%s' "$index" | sed 's/},{/}\n{/g' | grep '"lts":"' | grep -m1 -o '"version":"v[0-9.]*"' | sed -E 's/.*"(v[0-9.]+)"/\1/' || true)"
  fi
  [[ -n "$version" ]] || return 1
  printf '%s' "$version"
}

install_node() {
  step "Node.js"
  if [[ "$USE_SYSTEM_NODE" == "1" ]]; then
    command -v node >/dev/null 2>&1 || die "No hay Node en el sistema y pediste --sin-node."
    NODE_BIN="$(command -v node)"
    log "Usando el Node del sistema: $($NODE_BIN -v)"
    return
  fi

  local arch version tmpdir url
  case "$(uname -m)" in
    x86_64) arch="x64" ;;
    aarch64|arm64) arch="arm64" ;;
    *) die "Arquitectura no soportada por el instalador: $(uname -m)" ;;
  esac

  version="$(detect_lts_version || true)"
  if [[ -z "$version" ]]; then
    if command -v node >/dev/null 2>&1; then
      warn "No se pudo consultar nodejs.org; uso el Node del sistema."
      NODE_BIN="$(command -v node)"
      return
    fi
    die "No se pudo determinar la versión de Node y no hay Node instalado."
  fi

  tmpdir="$(mktemp -d)"
  url="https://nodejs.org/dist/${version}/node-${version}-linux-${arch}.tar.xz"
  log "Descargando Node ${version} (${arch})..."
  curl -fL --retry 3 --connect-timeout 20 -o "${tmpdir}/node.tar.xz" "$url" || die "Falló la descarga de Node desde $url"
  mkdir -p "$INSTALL_ROOT/node"
  tar -xJf "${tmpdir}/node.tar.xz" -C "$INSTALL_ROOT/node" --strip-components=1
  rm -rf "$tmpdir"
  NODE_BIN="$INSTALL_ROOT/node/bin/node"
  log "Node instalado: $($NODE_BIN -v)"
}

install_printer_recovery() {
  step "Reconexión automática de la impresora"
  install -m 0755 "$SCRIPT_DIR/eroika-printer-recover.sh" /usr/local/bin/eroika-printer-recover
  install -m 0644 "$SCRIPT_DIR/eroika-printer-recover.service" /etc/systemd/system/eroika-printer-recover.service
  systemctl daemon-reload
  log "Helper de reconexión instalado en /usr/local/bin/eroika-printer-recover"
}

install_group_and_udev() {
  step "Permisos de la impresora térmica"
  if ! getent group "$PRINT_GROUP" >/dev/null 2>&1; then
    groupadd --system "$PRINT_GROUP"
    log "Grupo $PRINT_GROUP creado."
  fi
  usermod -aG "$PRINT_GROUP" "$TARGET_USER"
  log "El usuario $TARGET_USER pertenece al grupo $PRINT_GROUP."

  cat > /etc/udev/rules.d/99-eroika-printer.rules <<EOF
# EROika · impresora térmica USB ${PRINTER_VENDOR_ID}:${PRINTER_PRODUCT_ID}
SUBSYSTEM=="usb", ATTR{idVendor}=="${PRINTER_VENDOR_ID}", ATTR{idProduct}=="${PRINTER_PRODUCT_ID}", MODE="0660", GROUP="${PRINT_GROUP}"
SUBSYSTEM=="usb", KERNEL=="lp[0-9]*", MODE="0660", GROUP="${PRINT_GROUP}"
SUBSYSTEM=="tty", ATTR{idVendor}=="${PRINTER_VENDOR_ID}", ATTR{idProduct}=="${PRINTER_PRODUCT_ID}", MODE="0660", GROUP="${PRINT_GROUP}"
# Si el kernel enumera la impresora sin descriptor válido, se vuelve a enumerar
# para que aparezca /dev/usb/lpN y el hub retome la impresión solo.
SUBSYSTEM=="usb", ATTR{idVendor}=="${PRINTER_VENDOR_ID}", ATTR{idProduct}=="${PRINTER_PRODUCT_ID}", ACTION=="add", TAG+="systemd", ENV{SYSTEMD_WANTS}="eroika-printer-recover.service"
EOF
  udevadm control --reload-rules
  udevadm trigger --subsystem-match=usb --action=add || warn "No se pudieron re-disparar las reglas udev; reiniciá la compu si la impresora no aparece."
  log "Regla udev instalada en /etc/udev/rules.d/99-eroika-printer.rules"
}

install_hub() {
  step "EROika Local Hub"
  local target="$INSTALL_ROOT/eroika-local-hub"
  rm -rf "$target"
  mkdir -p "$target/data"
  cp -a "$HUB_SOURCE/src" "$target/src"
  if [[ -d "$HUB_SOURCE/Scripts" ]]; then cp -a "$HUB_SOURCE/Scripts" "$target/Scripts"; fi
  if [[ -d "$HUB_SOURCE/docs" ]]; then cp -a "$HUB_SOURCE/docs" "$target/docs"; fi
  if [[ -d "$HUB_SOURCE/install" ]]; then cp -a "$HUB_SOURCE/install" "$target/install"; fi
  cp -a "$HUB_SOURCE/package.json" "$target/package.json"
  if [[ -f "$HUB_SOURCE/README.md" ]]; then cp -a "$HUB_SOURCE/README.md" "$target/README.md"; fi
  install_hub_env "$target"
  chown -R "$TARGET_USER:$TARGET_USER" "$target"
  log "Hub instalado en $target"
}

# El hub necesita la URL y la clave pública de Supabase para leer las ventas y
# emitir los remitos. Se copia el .env de la PC origen; si no existe, se crea
# uno desde la plantilla para que el operador solo tenga que pegar esos dos
# datos (nunca se escriben claves privadas en el instalador).
install_hub_env() {
  local target="$1"
  if [[ -f "$HUB_SOURCE/.env" ]]; then
    cp -a "$HUB_SOURCE/.env" "$target/.env"
    log "Configuración de Supabase copiada a $target/.env"
    return 0
  fi
  if [[ -f "$HUB_SOURCE/.env.example" ]]; then
    cp -a "$HUB_SOURCE/.env.example" "$target/.env"
    warn "No había .env de origen: se creó $target/.env desde la plantilla."
    warn "Editá $target/.env con SUPABASE_URL y SUPABASE_ANON_KEY para que el hub imprima los remitos."
    return 0
  fi
  warn "No se encontró .env ni .env.example: el hub quedó sin conexión a Supabase (no imprime remitos)."
}

build_app() {
  local source="$1" label="$2" destination="$3"
  if [[ -z "$source" || ! -f "$source/package.json" ]]; then
    warn "No se encontró $label; se omite."
    return 0
  fi
  step "Compilando $label"
  local home npm_cmd
  home="$(getent passwd "$TARGET_USER" | cut -d: -f6)"
  home="${home:-/tmp}"
  npm_cmd="npm"
  if [[ -x "$INSTALL_ROOT/node/bin/npm" ]]; then npm_cmd="$INSTALL_ROOT/node/bin/npm"; fi

  # La app se compila con las variables públicas de Supabase: sin .env, la
  # caja queda sin conexión al proyecto en esa PC.
  if [[ ! -f "$source/.env" && -f "$source/.env.example" ]]; then
    cp -a "$source/.env.example" "$source/.env"
    warn "$label no tenía .env: se creó desde la plantilla."
    warn "Completá $source/.env con VITE_SUPABASE_URL y VITE_SUPABASE_ANON_KEY y volvé a compilar."
  fi

  if [[ -f "$source/package-lock.json" ]]; then
    runuser -u "$TARGET_USER" -- env HOME="$home" PATH="$(dirname "$NODE_BIN"):/usr/local/bin:/usr/bin:/bin" \
      bash -c "cd '$source' && '$npm_cmd' ci --no-audit --no-fund" \
      || die "Falló la instalación de dependencias de $label."
  else
    runuser -u "$TARGET_USER" -- env HOME="$home" PATH="$(dirname "$NODE_BIN"):/usr/local/bin:/usr/bin:/bin" \
      bash -c "cd '$source' && '$npm_cmd' install --no-audit --no-fund" \
      || die "Falló la instalación de dependencias de $label."
  fi

  runuser -u "$TARGET_USER" -- env HOME="$home" PATH="$(dirname "$NODE_BIN"):/usr/local/bin:/usr/bin:/bin" \
    bash -c "cd '$source' && '$npm_cmd' run build" \
    || die "Falló la compilación de $label."

  [[ -d "$source/dist" ]] || die "$label no generó la carpeta dist."
  rm -rf "$destination"
  mkdir -p "$destination"
  cp -a "$source/dist/." "$destination/"
  chown -R "$TARGET_USER:$TARGET_USER" "$destination"
  log "$label compilado en $destination"
}

install_service() {
  step "Servicio del sistema"
  local unit="/etc/systemd/system/${SERVICE_NAME}.service"
  local app_dir="$INSTALL_ROOT/caja"
  local stock_dir="$INSTALL_ROOT/stock"
  if [[ ! -d "$app_dir" ]]; then app_dir=""; fi
  if [[ ! -d "$stock_dir" ]]; then stock_dir=""; fi

  cat > "$unit" <<EOF
[Unit]
Description=EROika Local Hub (punto de venta e impresora térmica)
After=local-fs.target

[Service]
Type=simple
User=${TARGET_USER}
Group=${TARGET_USER}
SupplementaryGroups=${PRINT_GROUP}
WorkingDirectory=${INSTALL_ROOT}/eroika-local-hub
Environment=NODE_ENV=production
Environment=HOST=127.0.0.1
Environment=PORT=${HUB_PORT}
Environment=EROIKA_PRINTER_TRANSPORT=local
Environment=EROIKA_PRINTER_SETTLE_MS=${SETTLE_MS}
Environment=EROIKA_PRINTER_RECONNECT_MS=5000
Environment=EROIKA_PRINTER_VENDOR_ID=${PRINTER_VENDOR_ID}
Environment=EROIKA_PRINTER_PRODUCT_ID=${PRINTER_PRODUCT_ID}
Environment=EROIKA_APP_DIR=${app_dir}
Environment=EROIKA_STOCK_DIR=${stock_dir}
ExecStart=${NODE_BIN} ${INSTALL_ROOT}/eroika-local-hub/src/server.js
Restart=always
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ProtectHome=true
ReadWritePaths=${INSTALL_ROOT}/eroika-local-hub/data
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
EOF

  systemctl daemon-reload
  systemctl enable "$SERVICE_NAME" >/dev/null
  systemctl restart "$SERVICE_NAME"
  log "Servicio ${SERVICE_NAME} habilitado y arrancado."
}

install_desktop() {
  step "Acceso directo"
  install -m 0755 "$SCRIPT_DIR/eroika-launcher.sh" /usr/local/bin/eroika
  install -m 0644 "$SCRIPT_DIR/eroika.desktop" /usr/share/applications/eroika.desktop
  if command -v update-desktop-database >/dev/null 2>&1; then
    update-desktop-database /usr/share/applications >/dev/null 2>&1 || true
  fi

  local icon_source="$CAJA_SOURCE/public/icon.svg"
  if [[ -f "$icon_source" ]]; then
    install -m 0644 "$icon_source" /usr/share/icons/hicolor/scalable/apps/eroika.svg
    sed -i 's|^Icon=.*|Icon=eroika|' /usr/share/applications/eroika.desktop
  fi

  local desktop_dir
  desktop_dir="$(getent passwd "$TARGET_USER" | cut -d: -f6)/Desktop"
  if [[ -d "$desktop_dir" ]]; then
    cp -f /usr/share/applications/eroika.desktop "$desktop_dir/eroika.desktop"
    chmod 0755 "$desktop_dir/eroika.desktop"
    chown "$TARGET_USER:$TARGET_USER" "$desktop_dir/eroika.desktop" 2>/dev/null || true
    if command -v gio >/dev/null 2>&1; then
      runuser -u "$TARGET_USER" -- gio set "$desktop_dir/eroika.desktop" metadata::trusted true >/dev/null 2>&1 || true
    fi
    log "Acceso directo en $desktop_dir/eroika.desktop"
  fi
}

print_status() {
  local status
  status="$(curl -fsS --max-time 5 "http://127.0.0.1:${HUB_PORT}/api/printing/status" 2>/dev/null || true)"
  [[ -n "$status" ]] || return 0
  if command -v python3 >/dev/null 2>&1; then
    printf '%s' "$status" | python3 -c 'import json,sys
data = json.load(sys.stdin)
printer = data.get("printer")
transport = data.get("transport")
device = data.get("device") or "sin dispositivo"
available = "lista" if data.get("available") else "NO disponible"
print("  Impresora: %s · %s · %s · %s" % (printer, transport, device, available))
if data.get("message"): print("  " + data["message"])
if data.get("hint"): print("  " + data["hint"])' || true
  else
    printf '  %s\n' "$status"
  fi
}

verify() {
  step "Verificación"
  sleep 2
  if systemctl is-enabled "$SERVICE_NAME" >/dev/null 2>&1; then
    log "El servicio arranca solo al encender la compu."
  else
    warn "El servicio no quedó habilitado."
  fi

  if ! systemctl is-active "$SERVICE_NAME" >/dev/null 2>&1; then
    warn "El servicio no está activo. Logs:"
    journalctl -u "$SERVICE_NAME" -n 30 --no-pager || true
    return 0
  fi
  log "El servicio está activo."

  if curl -fsS --max-time 5 "http://127.0.0.1:${HUB_PORT}/api/health" >/dev/null 2>&1; then
    log "El hub responde en http://127.0.0.1:${HUB_PORT}"
  else
    warn "El hub no responde en el puerto ${HUB_PORT}."
    return 0
  fi

  print_status

  if [[ "$PRINT_TEST" == "1" ]]; then
    log "Imprimiendo ticket de prueba..."
    curl -fsS --max-time 15 -X POST "http://127.0.0.1:${HUB_PORT}/api/printing/test" || warn "Falló la impresión de prueba."
  fi
}

if [[ "${BASH_SOURCE[0]}" == "${0}" ]]; then
  main "$@"
fi
