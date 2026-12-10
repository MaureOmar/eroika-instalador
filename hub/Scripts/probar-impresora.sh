#!/usr/bin/env bash
# EROika · prueba de impresión (estado + ticket de prueba + diagnóstico)

set -u

HUB_URL="${HUB_URL:-http://127.0.0.1:8787}"

echo "-- Estado --"
curl -s "${HUB_URL}/api/printing/status"
echo
echo
echo "-- Ticket de prueba --"
curl -s -X POST "${HUB_URL}/api/printing/test" -H 'Content-Type: application/json' -d '{}'
echo
echo
echo "-- Diagnóstico (3 bloques: A=CR+LF, B=LF, C=ASCII) --"
curl -s -X POST "${HUB_URL}/api/printing/diagnostico" -H 'Content-Type: application/json' -d '{}'
echo
