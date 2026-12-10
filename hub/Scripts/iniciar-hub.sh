#!/usr/bin/env bash
# EROika · inicia el hub local con los permisos de impresora

set -u

cd "$(dirname "$0")/.." || exit 1

if id -nG | tr ' ' '\n' | grep -qx lp; then
  exec node --watch src/server.js
fi

if getent group lp | cut -d: -f4 | tr ',' '\n' | grep -qx "${USER}"; then
  echo "Iniciando el hub con el grupo lp (permiso de impresión)..."
  exec sg lp -c 'node --watch src/server.js'
fi

echo "AVISO: ${USER} no pertenece al grupo lp."
echo "       Ejecutá:  bash Scripts/setup-impresora.sh instalar"
echo "       y después volvé a correr este script."
exec node --watch src/server.js
