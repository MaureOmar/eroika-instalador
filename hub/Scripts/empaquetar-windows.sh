#!/usr/bin/env bash
# EROika · arma los paquetes de instalación para Windows.
#
# Genera dos zips listos para publicar en un GitHub Release:
#   EROika-Para-Windows.zip            (~7 MB)  instala y descarga Node si hace falta
#   EROika-Para-Windows-Offline.zip    (~42 MB) trae node.exe portable: instala sin internet
#
# Uso:
#   bash Scripts/empaquetar-windows.sh [--salida DIR] [--node VERSION] [--sin-offline]
#
# No toca la lógica de la app: solo copia archivos ya compilados y los empaqueta.

set -Eeuo pipefail

SCRIPT_PATH="$(readlink -f "${BASH_SOURCE[0]}")"
SCRIPT_DIR="$(dirname "$SCRIPT_PATH")"
HUB_SOURCE="$(cd "$SCRIPT_DIR/.." && pwd)"
WORKSPACE="$(dirname "$HUB_SOURCE")"

CAJA_SOURCE=""
STOCK_SOURCE=""
OUT_DIR="/home/omar/Escritorio"
NODE_VERSION="22.21.1"
WITH_OFFLINE=1
CACHE_DIR="${EROIKA_PKG_CACHE:-/tmp/opencode/eroika-pkg-cache}"

log() { printf '\033[0;36m[EROika]\033[0m %s\n' "$*"; }
step() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
warn() { printf '\033[0;33m[aviso]\033[0m %s\n' "$*" >&2; }
die() { printf '\033[0;31m[error]\033[0m %s\n' "$*" >&2; exit 1; }

usage() {
  cat <<'EOF'
Arma los paquetes de instalación de EROika para Windows.

Opciones:
  --salida DIR     Carpeta donde dejar los .zip (por defecto: /home/omar/Escritorio)
  --node VERSION   Versión de Node portable para el paquete offline (por defecto: 22.21.1)
  --sin-offline    Genera solo el paquete liviano
  -h, --help       Esta ayuda
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --salida) OUT_DIR="$2"; shift 2 ;;
    --node) NODE_VERSION="$2"; shift 2 ;;
    --sin-offline) WITH_OFFLINE=0; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die "Opción desconocida: $1" ;;
  esac
done

# --------------------------------------------------------------------------
# 1. Fuentes
# --------------------------------------------------------------------------
[[ -d "$HUB_SOURCE/src" ]] || die "No se encontró src/ en $HUB_SOURCE"
[[ -f "$HUB_SOURCE/install/windows/instalar.ps1" ]] || die "Falta install/windows/instalar.ps1"
[[ -f "$HUB_SOURCE/install/windows/INSTALAR.bat" ]] || die "Falta install/windows/INSTALAR.bat"
[[ -f "$HUB_SOURCE/install/windows/imprimir.ps1" ]] || die "Falta install/windows/imprimir.ps1"

if [[ -z "$CAJA_SOURCE" ]]; then
  for candidate in "$WORKSPACE/Gestor Caja minorista Accesorios/dist" "$WORKSPACE/caja"; do
    [[ -f "$candidate/index.html" ]] && CAJA_SOURCE="$candidate" && break
  done
fi
if [[ -z "$STOCK_SOURCE" ]]; then
  for candidate in "$WORKSPACE/Proyecto Gestor Stock Minorista Accesorios/frontend/dist" "$WORKSPACE/stock"; do
    [[ -f "$candidate/index.html" ]] && STOCK_SOURCE="$candidate" && break
  done
fi

[[ -n "$CAJA_SOURCE" ]] || warn "No se encontró el dist de Caja: el paquete quedará sin la app."
[[ -n "$STOCK_SOURCE" ]] || warn "No se encontró el dist de Stock: el paquete quedará sin la app."

mkdir -p "$OUT_DIR" "$CACHE_DIR"

# --------------------------------------------------------------------------
# 2. Carpeta de empaquetado (misma estructura que recibe el instalador)
# --------------------------------------------------------------------------
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT

cp "$HUB_SOURCE/install/windows/INSTALAR.bat" "$STAGE/"
cp "$HUB_SOURCE/install/windows/instalar.ps1" "$STAGE/"
cp "$HUB_SOURCE/install/windows/imprimir.ps1" "$STAGE/"
cp "$HUB_SOURCE/install/windows/diagnostico.ps1" "$STAGE/"
cp "$HUB_SOURCE/install/windows/instalar-impresora.ps1" "$STAGE/"
cp "$HUB_SOURCE/install/windows/INSTALAR-IMPRESORA.bat" "$STAGE/"
cp -r "$HUB_SOURCE/install/windows/driver" "$STAGE/driver"
cp "$HUB_SOURCE/package.json" "$STAGE/"
cp -r "$HUB_SOURCE/src" "$STAGE/src"
if [[ -f "$HUB_SOURCE/.env" ]]; then
  cp "$HUB_SOURCE/.env" "$STAGE/"
else
  warn "No se encontró .env del hub: el instalador lo creará desde cero."
fi

copy_app() {
  local origen="$1" destino="$2"
  [[ -z "$origen" ]] && return 0
  mkdir -p "$destino"
  rsync -a --exclude='*.map' "$origen/" "$destino/"
}

copy_app "$CAJA_SOURCE" "$STAGE/caja"
copy_app "$STOCK_SOURCE" "$STAGE/stock"

log "Paquete liviano:"
du -sh "$STAGE" | sed 's/^/  /'

# --------------------------------------------------------------------------
# 3. Paquete liviano
# --------------------------------------------------------------------------
LIVIANO="$OUT_DIR/EROika-Para-Windows.zip"
step "Generando $(basename "$LIVIANO")"
rm -f "$LIVIANO"
(cd "$STAGE" && zip -r -q "$LIVIANO" .)
unzip -t -q "$LIVIANO" >/dev/null || die "El zip liviano quedó corrupto"
ls -lh "$LIVIANO" | awk '{print "  " $9 " (" $5 ")"}'

# --------------------------------------------------------------------------
# 4. Paquete offline (node.exe portable dentro)
# --------------------------------------------------------------------------
if [[ "$WITH_OFFLINE" -eq 1 ]]; then
  step "Preparando Node portable v$NODE_VERSION para el paquete offline"
  NODE_ZIP="$CACHE_DIR/node-v$NODE_VERSION-win-x64.zip"
  if [[ ! -f "$NODE_ZIP" ]]; then
    log "Descargando node-v$NODE_VERSION-win-x64.zip desde nodejs.org..."
    curl -fL --retry 3 -o "$NODE_ZIP.part" "https://nodejs.org/dist/v$NODE_VERSION/node-v$NODE_VERSION-win-x64.zip"
    mv "$NODE_ZIP.part" "$NODE_ZIP"
  fi
  [[ -f "$NODE_ZIP" ]] || die "No se pudo obtener el zip de Node $NODE_VERSION"

  NODE_EXTRACT="$(mktemp -d)"
  unzip -q -o "$NODE_ZIP" -d "$NODE_EXTRACT"
  NODE_BIN="$(find "$NODE_EXTRACT" -maxdepth 2 -name 'node.exe' | head -1)"
  [[ -n "$NODE_BIN" ]] || die "El zip de Node no contiene node.exe"
  mkdir -p "$STAGE/node"
  cp "$NODE_BIN" "$STAGE/node/node.exe"
  rm -rf "$NODE_EXTRACT"
  log "node.exe listo: $(du -h "$STAGE/node/node.exe" | cut -f1)"

  OFFLINE="$OUT_DIR/EROika-Para-Windows-Offline.zip"
  step "Generando $(basename "$OFFLINE")"
  rm -f "$OFFLINE"
  (cd "$STAGE" && zip -r -q "$OFFLINE" .)
  unzip -t -q "$OFFLINE" >/dev/null || die "El zip offline quedó corrupto"
  ls -lh "$OFFLINE" | awk '{print "  " $9 " (" $5 ")"}'
  rm -rf "$STAGE/node"
fi

# --------------------------------------------------------------------------
# 5. Paquete solo de la impresora (chico, para el boton de la web)
# --------------------------------------------------------------------------
IMPRESORA="$OUT_DIR/EROika-Impresora.zip"
step "Generando $(basename "$IMPRESORA")"
STAGE_IMPR="$(mktemp -d)"
cp "$HUB_SOURCE/install/windows/INSTALAR-IMPRESORA.bat" "$STAGE_IMPR/"
cp "$HUB_SOURCE/install/windows/instalar-impresora.ps1" "$STAGE_IMPR/"
cp -r "$HUB_SOURCE/install/windows/driver" "$STAGE_IMPR/driver"
rm -f "$IMPRESORA"
(cd "$STAGE_IMPR" && zip -r -q "$IMPRESORA" .)
unzip -t -q "$IMPRESORA" >/dev/null || die "El zip de la impresora quedó corrupto"
ls -lh "$IMPRESORA" | awk '{print "  " $9 " (" $5 ")"}'
rm -rf "$STAGE_IMPR"

# --------------------------------------------------------------------------
# 6. Resumen
# --------------------------------------------------------------------------
step "Listo"
log "Archivos generados en $OUT_DIR:"
ls -lh "$OUT_DIR"/EROika-Para-Windows*.zip "$OUT_DIR"/EROika-Impresora.zip | awk '{print "  " $9 " (" $5 ")"}'
log "Recordá adjuntarlos a un GitHub Release público para que Caja pueda enlazarlos."
