# EROika · Configuración OFICIAL de impresión

Este documento fija la configuración de impresión que se debugueó y quedó **estable y verificada**.
Es la referencia única: cualquier cambio debe pasar por acá y sus tests.

## Mecanismo oficial

- **Transporte**: USB directo al dispositivo (`/dev/usb/lpN`), escritura byte a byte del payload ESC/POS.
- **Sin CUPS**: no hay spooler, ni cola, ni `lp`. El hub escribe y cierra el puerto.
- **Servicio local**: `eroika-local-hub`, proceso Node en `127.0.0.1:8787` (API `/api/*`).
- **Espera post-escritura**: `EROIKA_PRINTER_SETTLE_MS=400`. Esta clone **descarta el buffer si el puerto
  se cierra enseguida**; por eso el puerto queda abierto 400 ms después de escribir. No reducir sin probar.
- **Payload**: ESC/POS 80 mm, `ESC @` (init) + `ESC t 2` (CP850), texto con `CR+LF`, cierre `ESC d 4` + `GS V 0`.
- **Codificación**: CP850 (acentos y `ñ` correctos en español).
- **Corte**: `ESC d 4` + `GS V 0` (corte parcial automático).
- **Detección del dispositivo**: por USB vendor/product `0483:5743`; si no matchea, primer `/dev/usb/lp*`.
  Variables: `EROIKA_PRINTER_VENDOR_ID`, `EROIKA_PRINTER_PRODUCT_ID`, `EROIKA_PRINTER_DEVICE`.
- **Permiso**: el usuario del hub debe poder escribir `/dev/usb/lpN`. En la instalación oficial el grupo es `eroika`
  (creado por `install/linux/instalar.sh` con una regla udev) y el servicio systemd corre con
  `SupplementaryGroups=eroika`. A mano se puede usar el grupo `lp` del sistema.

## Instalación oficial (Linux)

```bash
sudo bash install/linux/instalar.sh
```

El servicio `eroika-hub` queda con:

```
Environment=EROIKA_PRINTER_TRANSPORT=local
Environment=EROIKA_PRINTER_SETTLE_MS=400
Environment=EROIKA_PRINTER_VENDOR_ID=0483
Environment=EROIKA_PRINTER_PRODUCT_ID=5743
SupplementaryGroups=eroika
```

Con `EROIKA_PRINTER_TRANSPORT=local` el hub **nunca** cae a CUPS: si la impresora no está conectada devuelve un error
visible en la caja en vez de sacar hojas en blanco.

## Instalación oficial (Windows 10/11)

El **payload es exactamente el mismo** (ESC/POS, CP850, `CR+LF`, `ESC d 4` + `GS V 0`) y la misma espera de 400 ms.
Lo único que cambia es cómo se llega a la impresora: en Windows no existe `/dev/usb/lpN`, así que el hub escribe los
mismos bytes en el spooler con **`WritePrinter` + `DATATYPE=RAW`** (`install/windows/imprimir.ps1`, `winspool.drv`).

```powershell
powershell -ExecutionPolicy Bypass -File install/windows\instalar.ps1
# o bien, con la impresora ya elegida:
powershell -ExecutionPolicy Bypass -File install/windows\instalar.ps1 -Printer "Xprinter XP-80 (POS-80C)"
```

El instalador detecta las impresoras instaladas (`Get-Printer`), descarta las virtuales (`Microsoft Print to PDF`,
`XPS Document Writer`, `Fax`, `OneNote`), elige la POS y escribe en el `.env` del hub:

```
EROIKA_PRINTER=Xprinter XP-80 (POS-80C)     (nombre EXACTO del spooler de Windows)
EROIKA_PRINTER_TRANSPORT=local              (nunca CUPS: en Windows no existe lp/lpadmin)
EROIKA_PRINTER_SETTLE_MS=400
EROIKA_PRINTER_RECONNECT_MS=5000
```

### Selección de la impresora en Windows

El orden es estricto y **nunca** se usa la primera impresora del sistema:

1. `EROIKA_PRINTER_DEVICE` → nombre exacto (si no existe, no se elige otra: es estricto).
2. `EROIKA_PRINTER` → nombre exacto del spooler.
3. Impresora física cuyo nombre coincide con el patrón POS (`Xprinter`, `XP-80`, `POS-80`, …).
4. Única impresora física instalada.
5. Error con la lista de impresoras instaladas, para configurar `EROIKA_PRINTER` a mano.

Las impresoras virtuales (`Microsoft Print to PDF`, `XPS Document Writer`, `Fax`, `OneNote`, puertos `PORTPROMPT:`/`FILE:`)
**nunca** son candidatas: Windows 11 las trae instaladas y capturarían los tickets.

El VID:PID `0483:5743` se verifica con `Win32_PnPEntity`: el estado del hub solo lo reporta si el dispositivo USB
está realmente conectado (`GET /api/printing/status` → `usb.vendor`/`usb.product`). Si la impresora está enchufada
pero sin cola instalada, el estado se marca como **degradado**.

### Driver recomendado

**Driver oficial del fabricante (Xprinter XP-80)**. El driver oficial habla ESC/POS nativo y acepta trabajos RAW.
El driver `Generic / Text Only` puede funcionar, pero el spooler a veces reescribe los bytes y el ticket sale cortado:
si se usa, validar con `POST /api/printing/diagnostico` (3 bloques: `CR+LF`, `LF` solo, ASCII).

## Variables de entorno oficiales

| Variable | Valor oficial | Qué hace |
| --- | --- | --- |
| `EROIKA_PRINTER_TRANSPORT` | `local` | Transporte usado por el servicio. `auto` y `cups` siguen disponibles en el código como respaldo, pero la instalación oficial usa `local`. En Windows `local` y `auto` son equivalentes: **nunca** se usa CUPS. |
| `EROIKA_PRINTER_SETTLE_MS` | `400` | Espera con el puerto abierto tras escribir. |
| `EROIKA_PRINTER_RECONNECT_MS` | `5000` | Espera máxima de reconexión antes de devolver el error. |
| `EROIKA_PRINTER_DEVICE` | (vacío) | Fuerza un destino concreto: nodo `/dev/usb/lpN` en Linux, **nombre exacto de la impresora** en Windows. Es estricto: si no existe, no se elige otra. |
| `EROIKA_PRINTER_VENDOR_ID` | `0483` | Vendor USB de la impresora. |
| `EROIKA_PRINTER_PRODUCT_ID` | `5743` | Product USB de la impresora. |
| `EROIKA_PRINTER` | `POS-80C` | Nombre del destino: cola CUPS en Linux, **nombre de la impresora en el spooler de Windows** (puede tener espacios). |
| `EROIKA_PRINTER_WAIT_MS` | `2500` | Espera máxima de un trabajo en CUPS (solo respaldo, no aplica en Windows). |
| `HOST` / `PORT` | `127.0.0.1` / `8787` | Escucha del hub. |

## Reconexión de la impresora (apagada / desconectada / cable movido)

El kernel puede enumerar la impresora con el **descriptor roto** al volver de apagarse:

```
usb 3-1.1: config index 0 descriptor too short (expected 32, got 9)
usb 3-1.1: config 1 has 0 interfaces
```

En ese caso el driver `usblp` **no se enlaza** y **no existe `/dev/usb/lpN`**: no es un problema del hub, es del kernel.
El hub detecta ese estado ("degradado": USB enumerado sin nodo `lpN`) y avisa con un mensaje accionable.

Qué hace el sistema completo:

1. **Hub (`src/printing.js`)**: en cada intento de impresión re-resuelve el dispositivo; si no hay nodo, espera hasta
   `EROIKA_PRINTER_RECONNECT_MS` a que el sistema lo vuelva a asignar y **imprime solo** cuando aparece.
   Si el nodo desaparece durante la escritura (`ENOENT`), re-resuelve y reintenta **una vez** (nada se escribió, no
   duplica el ticket). Un error distinto (`EIO`) **no** se reintenta solo: puede haber salido a medias.
2. **Recuperación del sistema (root, instalada una sola vez)**: `install/linux/eroika-printer-recover.sh` (como
   `/usr/local/bin/eroika-printer-recover`) reinicia el puerto USB (`usbreset`, con fallback a `unbind`/`bind` de sysfs)
   y espera a que aparezca `/dev/usb/lpN`. Lo dispara la regla udev `99-eroika-printer.rules`
   (`SYSTEMD_WANTS=eroika-printer-recover.service`) cada vez que se enchufa o se enciende la impresora.
3. **Reimpresión sin duplicar la venta**: la venta queda registrada aunque el ticket no salga. El botón
   **"Reimprimir ticket térmico"** del historial llama a `POST /api/printing/tickets` con el número de comprobante:
   imprime el ticket, **no** registra una segunda venta ni una segunda operación de caja.

Prueba manual (pide sudo, en caliente):

```bash
bash Scripts/setup-impresora.sh diagnostico   # estado sin sudo
sudo bash Scripts/setup-impresora.sh reconectar  # fuerza la re-enumeración y espera el nodo lpN
```

Si la impresora está apagada o desconectada, el ticket falla con un error claro y la venta sigue registrada:
el hub no bloquea la caja ni registra operaciones duplicadas.

## Flujo verificado

1. Impresora conectada por USB y encendida.
2. `eroika-local-hub` corriendo con permiso de escritura sobre `/dev/usb/lpN`.
3. `POST /api/printing/test` → ticket de prueba. `POST /api/printing/tickets` → remito de una venta.
4. Latencia observada: **~400 ms** por ticket (escritura + espera de settle).
5. El ticket sale con acentos correctos y se corta solo.

## Verificación

```bash
cd "/home/omar/Escritorio/eroika-local-hub"
npm test                                   # incluye el bloqueo de regresión de impresión
bash Scripts/probar-impresora.sh           # estado + prueba + diagnóstico
node Scripts/prueba-ventas.mjs 10 --reset  # 10 ventas con remito impreso
```

## Fuente de verdad del ticket

El hub **nunca** imprime datos propios: la venta se resuelve siempre contra Supabase (RPC `get_sale`, con el token del
operario). Si el comprobante no está en Supabase, responde `404` y no se imprime nada. La base local
(`data/demo-db.json`) y su API quedan **retiradas** salvo que se habilite `EROIKA_DEMO_API=1` para la herramienta de
prueba `Scripts/prueba-*.mjs`.

El estado de impresión (`GET /api/printing/status`) expone un campo `state` normalizado
(`ready | no-printer | printer-offline | degraded | error`) y `auth.state`
(`ok | missing | invalid | expired | unknown`) para que la app decida la interfaz. No expone nombres de operarios,
sucursales, credenciales ni rutas internas.

## Reglas de cambio

- No modificar `src/printing.js` sin actualizar este documento y `test/impresion-oficial.test.js`.
- No cambiar `EROIKA_PRINTER_SETTLE_MS` por debajo de 400 ms sin reimprimir y verificar en papel.
- No reintroducir CUPS como camino principal de impresión.
- El formato del ticket y el PDF no se tocan: son la cara visible de EROika.
