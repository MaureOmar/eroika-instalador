#!/usr/bin/env bash
# EROika · lanzador de escritorio. Espera al hub y abre la app en el navegador.
set -u

URL="${EROIKA_URL:-http://127.0.0.1:8787/}"
HEALTH="${EROIKA_HEALTH:-http://127.0.0.1:8787/api/health}"

for _ in $(seq 1 40); do
  if curl -fsS --max-time 2 "$HEALTH" >/dev/null 2>&1; then break; fi
  sleep 0.5
done

if command -v xdg-open >/dev/null 2>&1; then
  xdg-open "$URL" >/dev/null 2>&1 &
elif command -v sensible-browser >/dev/null 2>&1; then
  sensible-browser "$URL" >/dev/null 2>&1 &
elif command -v google-chrome >/dev/null 2>&1; then
  google-chrome "$URL" >/dev/null 2>&1 &
elif command -v firefox >/dev/null 2>&1; then
  firefox "$URL" >/dev/null 2>&1 &
else
  printf 'No se encontró un navegador. Abrí %s\n' "$URL"
fi
