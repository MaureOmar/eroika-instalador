# Caja: reglas de sesión (oficial)

Este documento fija el comportamiento de la caja. Es la referencia para el hub, la app de Caja y cualquier cliente.

## Fuente única de verdad

El **hub** (`eroika-local-hub`) es el dueño de la sesión. La app de Caja no guarda la sesión en su propio estado ni
calcula su propia duración: consume lo que el hub devuelve.

- `GET /api/cash/session` devuelve la sesión abierta (`session`) y la política vigente (`policy.durationMs`).
- `POST /api/cash/session/open` abre la caja: guarda `cashier`, `branch`, `initialBalance`, `openedAt` y `expiresAt`.
- `POST /api/cash/session/close` cierra la caja: `{"reason":"manual"}` (cierre explícito) o `{"reason":"timeout"}`
  (vencimiento).
- La sesión vive en el archivo de datos del hub (`EROIKA_DATA_FILE`, por defecto `data/demo-db.json`) y sobrevive a
  reinicios del proceso.

## Duración: 3 horas exactas

- La caja dura **3 horas** (`10800000 ms`) desde `openedAt`.
- El vencimiento se calcula una sola vez, al abrir, y queda **persistido** en `expiresAt`.
- Las ventas **no** renuevan el vencimiento. Recargar la página tampoco.
- El cliente usa `expiresAt` (nunca un contador en memoria). Si no conoce el vencimiento, **no cierra la caja**.
- La duración está definida en un solo lugar: `SESSION_DURATION_MS` en `src/db.js` del hub. El Back local usa el mismo
  valor y la app lo recibe por `policy.durationMs`.

## Qué cierra y qué no cierra la caja

| Evento | ¿Cierra la caja? |
| --- | --- |
| Vender / cobrar | No |
| Imprimir el remito | No |
| Vaciar el carrito | No |
| Recargar la página o reiniciar el proceso | No |
| Vender 10 veces seguidas | No |
| Cierre manual desde la app | Sí |
| Vencimiento de las 3 horas | Sí |

## Cierre por vencimiento (`reason: "timeout"`)

- Si la caja **ya venció**: se cierra con `closedReason: "timeout"`, `closedAt` = `expiresAt`.
- Si la caja **sigue vigente**: el hub **ignora** el cierre y responde `{"closed":false,"expired":false}`. La caja queda
  abierta. Esta protección evita que un temporizador del cliente (o una diferencia de reloj) mate una caja viva.

## Cobro con la caja vencida

`POST /api/sales` con la caja vencida o sin caja abierta responde `4xx` con un mensaje explícito:

- sin caja abierta: `400` → `No hay una caja abierta. Apertura obligatoria antes de cobrar.`
- caja vencida: `409` → `La caja venció. Tenés que abrir una caja nueva antes de cobrar.`

Después del vencimiento hay que abrir una caja nueva (operario, sucursal y saldo inicial).

## Sesiones antiguas o incompletas

Al cargar el archivo de datos, el hub normaliza las sesiones abiertas: si falta `expiresAt`, lo completa con
`openedAt + 3 horas` (o con la hora actual si tampoco hay `openedAt`). Nunca se cierra una caja por falta de datos.

## Concurrencia

Dos instancias del hub sobre el mismo archivo pueden pisarse. Para evitarlo, el store recalcula la firma del archivo
antes de cada escritura y recarga el estado si el archivo cambió en disco (`JsonStore.reloadFromDisk`). Aun así, en
producción hay una sola instancia por archivo (`systemd` lo garantiza con un servicio único).

## Bitácora

El hub registra cada evento en la salida estándar con el prefijo `[caja]`:

```
[caja] caja abierta id=CS-0001 cajero=Sofía M. sucursal=1 saldoInicial=5000 vence=2026-12-01T10:00:00.000Z
[caja] venta registrada comprobante=T-849109 caja=CS-0001 total=12400
[caja] cierre por vencimiento ignorado: la caja sigue vigente id=CS-0001 vence=2026-12-01T10:00:00.000Z
[caja] cobro rechazado: caja vencida id=CS-0001
```

## Verificación

```bash
cd eroika-local-hub
node Scripts/prueba-caja.mjs   # 15 verificaciones, archivo de datos aislado
npm test                        # suite completa del hub
```

En la app: `npx vitest run Services/tests/sessionRules.test.js Back/tests/business.test.js`.
