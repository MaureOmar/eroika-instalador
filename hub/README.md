# EROika Local Hub

**ADVERTENCIA: entorno EXCLUSIVAMENTE DEMOSTRACIÓN LOCAL.** No usa Supabase, servicios remotos ni dependencias externas. Solo escucha en `127.0.0.1:8787`.

## Uso

```bash
npm start
npm run dev
npm test
curl http://127.0.0.1:8787/api/health
```

La base de datos se crea y se siembra en `data/demo-db.json`. Cada escritura se realiza mediante un archivo temporal y `rename` atómico. `POST /api/demo/reset` restaura el seed.

## Instalación automática (Linux)

Para instalar EROika completo en una compu de caja, una sola vez, con permisos de administrador:

```bash
sudo bash install/linux/instalar.sh
```

El instalador deja todo listo y **arranca solo al encender la compu**:

| Qué | Resultado |
| --- | --- |
| Grupo `eroika` + regla udev | el hub puede escribir en `/dev/usb/lpN` sin CUPS |
| Node.js portable en `/opt/eroika/node` | la compu destino no necesita Node instalado |
| Apps compiladas en `/opt/eroika/caja` y `/opt/eroika/stock` | el hub las sirve en `/` (Caja) y `/stock/` |
| Servicio `eroika-hub.service` | systemd, `SupplementaryGroups=eroika`, `EROIKA_PRINTER_TRANSPORT=local`, `EROIKA_PRINTER_SETTLE_MS=400` |
| Ícono "EROika" en el escritorio | abre `http://127.0.0.1:8787/` |

Opciones: `--caja RUTA`, `--stock RUTA`, `--sin-apps`, `--sin-node`, `--probar` (imprime un ticket de prueba),
`--raiz RUTA`.

```bash
systemctl status eroika-hub      # estado
journalctl -u eroika-hub -f      # logs en vivo
sudo bash /opt/eroika/eroika-local-hub/install/linux/desinstalar.sh   # desinstalar (--datos borra todo)
```

El plan para macOS, con sus límites reales, está en `install/README.md`.

## Instalación automática (Windows 10/11)

Una sola vez, con la impresora POS conectada y el **driver oficial del fabricante** instalado (Xprinter XP-80):

```powershell
powershell -ExecutionPolicy Bypass -File install\windows\instalar.ps1
# o bien, indicando la impresora a mano:
powershell -ExecutionPolicy Bypass -File install\windows\instalar.ps1 -Printer "Xprinter XP-80 (POS-80C)"
```

| Qué | Resultado |
| --- | --- |
| Node.js ≥ 18.17 | se exige instalado (LTS desde https://nodejs.org) |
| Impresora POS | se detecta con `Get-Printer`, se descartan las virtuales (Print to PDF, XPS, Fax, OneNote) |
| `C:\EROika\hub\.env` | nombre exacto de la impresora + `EROIKA_PRINTER_TRANSPORT=local` + `SETTLE_MS=400`, sin secretos |
| `C:\EROika\{hub,caja,stock}` | hub + apps compiladas servidas en `/` (Caja) y `/stock/` |
| Acceso directo + inicio automático | escritorio y carpeta de inicio de la sesión de Windows |

En Windows el hub imprime con `WritePrinter` + `DATATYPE=RAW` (`winspool.drv`): **el mismo payload** ESC/POS que en
Linux y la misma espera de 400 ms, sin CUPS y sin tocar el driver de la impresora.

```powershell
curl http://127.0.0.1:8787/api/printing/status      # device = nombre de la impresora, transport = windows-spooler
curl -X POST http://127.0.0.1:8787/api/printing/test   # ticket de prueba
```

### Rutas que sirve el hub

| Ruta | Qué es |
| --- | --- |
| `/` | app de Caja (compilada) |
| `/stock/` | app de Stock (compilada) |
| `/app/` | la misma app de Caja, montada en un subdirectorio |
| `/api/*` | API del hub |
| `/demo-api/*` | alias de `/api/*` (lo que usan las apps compiladas) |

Las apps compiladas se sirven con las rutas absolutas reescritas, así que funcionan igual en `/` que en `/app/`.

## Impresora térmica

El hub emite tickets ESC/POS de 80 mm. Hay dos transportes:

- **USB local (preferido)**: escribe los bytes directo en `/dev/usb/lpN`. Sin cola de CUPS, sin esperas: el ticket
  sale en ~400 ms. Es el modo por defecto porque el backend USB de CUPS (`cups-brf`) puede fallar y sacar hojas en
  blanco.
- **CUPS (respaldo)**: `lp -d <impresora> -o raw`. El hub habilita la cola si quedó deshabilitada y cancela el trabajo
  si la impresora no responde en 2,5 s, para no acumular trabajos pendientes.

La configuración **oficial y definitiva** está en `docs/IMPRESION-OFICIAL.md` y está protegida por
`test/impresion-oficial.test.js`.

```bash
lpstat -e
lpstat -p POS-80C
```

### Detalle de esta impresora (POS-80C / Printer-80)

Estas clonicas descartan el buffer si el puerto USB se cierra enseguida: hay que **mantener el puerto abierto ~400 ms
después de escribir** para que el texto salga. `EROIKA_PRINTER_SETTLE_MS` controla esa espera.

### Puesta en marcha de la impresora local

En cada compu de caja, **una sola vez**:

```bash
bash Scripts/setup-impresora.sh instalar   # da permisos de impresión (pide sudo)
bash Scripts/iniciar-hub.sh                # inicia el hub con esos permisos
bash Scripts/probar-impresora.sh           # prueba de impresión + diagnóstico
```

`instalar` suma el usuario al grupo `lp` (Linux exige permiso de administrador para escribir en una impresora USB) y
aparta el backend USB obsoleto de CUPS que imprimía hojas en blanco.

Después de eso, el día a día es: enchufar la impresora, prenderla y usar la caja. Si se cambia de impresora o de
puerto USB, el hub la vuelve a detectar solo en el próximo envío.

```bash
bash Scripts/setup-impresora.sh diagnostico   # estado actual, sin sudo
bash Scripts/setup-impresora.sh reconectar   # reconecta la impresora ahora (pide sudo)
bash Scripts/setup-impresora.sh reset        # reinicia el dispositivo USB (pide sudo)
```

La impresora debe estar enumerada por el kernel (`/dev/usb/lpN`). Si no aparece, apagá y encendé la impresora o
cambiá el cable/puerto USB: algunos cables solo cargan y otros equipos enumeran la impresora con 0 interfaces.

### Reconexión automática

Cuando el kernel enumera la impresora con el descriptor roto (`config index 0 descriptor too short`), el driver
`usblp` no se enlaza y **no existe `/dev/usb/lpN`**. Qué hace EROika:

- El **hub** re-resuelve el dispositivo en cada impresión y espera hasta 5 s (`EROIKA_PRINTER_RECONNECT_MS`) a que
  el sistema se lo vuelva a asignar; si el nodo desaparece durante la escritura, reintenta una sola vez.
- La **instalación oficial** deja instalado `eroika-printer-recover` (root), que reinicia el puerto USB y espera el
  nodo `lpN`. Lo dispara la regla udev cada vez que se enchufa o se enciende la impresora.
- Si la impresora sigue sin salir, la caja lo informa con un mensaje claro; **la venta queda registrada** y el
  ticket se reimprime desde el historial sin duplicar la venta.

Ver más en [`docs/IMPRESION-OFICIAL.md`](docs/IMPRESION-OFICIAL.md).

### Modo local: imprimir los remitos en cualquier PC

El hub lee la venta en **Supabase** (la venta ya no vive en la base local del hub) y la imprime en la impresora USB de
esa PC. Para que funcione, cada compu de caja necesita su propio archivo `.env` con la URL del proyecto y la **clave
pública**:

```bash
cd /opt/eroika/eroika-local-hub       # o la carpeta donde está el hub
cp .env.example .env
# editá .env:
#   SUPABASE_URL=https://<project-ref>.supabase.co
#   SUPABASE_ANON_KEY=sb_publishable_...
```

- El instalador (`install/linux/instalar.sh`) ya copia el `.env` de la PC origen; si no hay, crea uno desde la plantilla.
- **No hace falta reiniciar el hub** para cambiar esos datos: el `.env` se relee en cada impresión.
- Nunca se escribe `service_role` ni la clave secreta: el hub usa la clave pública y el token del operario.
- Si falta la configuración, el hub responde con un mensaje claro (`503 ... no tiene configurado el acceso a Supabase`)
  en vez de un "comprobante inexistente".

Comprobación rápida del estado:

```bash
curl -s http://127.0.0.1:8787/api/printing/status | python3 -m json.tool
# "supabase": { "configured": true }
```

### Prueba de ventas

```bash
node Scripts/prueba-ventas.mjs 10          # 10 ventas + impresión de cada remito
node Scripts/prueba-ventas.mjs 10 --reset  # restaura los datos demo antes de probar
```

Abre caja, crea 10 ventas (mix de cobro por menor/mayor y efectivo/tarjeta/transferencia), imprime el remito de cada
una y muestra la latencia de cada impresión.

Variables de entorno:

```bash
EROIKA_PRINTER=POS-80C             # nombre de la cola CUPS
EROIKA_PRINTER_DEVICE=/dev/usb/lp1 # fuerza un nodo local
EROIKA_PRINTER_TRANSPORT=local     # local (solo USB) | cups | auto
EROIKA_PRINTER_VENDOR_ID=0483      # USB vendor de la impresora
EROIKA_PRINTER_PRODUCT_ID=5743     # USB product de la impresora
EROIKA_PRINTER_WAIT_MS=2500        # espera máxima de un trabajo en CUPS
EROIKA_PRINTER_SETTLE_MS=400       # espera con el puerto USB abierto tras escribir
EROIKA_PRINTER_RECONNECT_MS=5000   # espera máxima de reconexión antes de fallar
```

## Dirección por local

El ticket y el comprobante PDF imprimen la dirección del local donde se cobró:

- Local 1: `Dir: Calle Tucumán - Local 1`
- Local 2: `Dir: Calle Tomas Guido 576 - Local 2`

## Apertura de caja: operario y sucursal

`POST /api/cash/session/open` recibe `cashier`, `initialBalance` y `branch` (1 o 2). La sesion guarda el operario y la
sucursal donde opera; el ticket y el comprobante PDF imprimen `Local 1` o `Local 2` segun esa sucursal.

```bash
curl -X POST http://127.0.0.1:8787/api/cash/session/open -H 'Content-Type: application/json' \
  -d '{"cashier":"Sofía M.","initialBalance":0,"branch":2}'
```

`GET /api/operators` devuelve los operarios registrados con la ultima sucursal en la que operaron.

### Reglas de la sesión de caja

El hub es la **única fuente de verdad** de la sesión. Detalle completo en [`docs/CAJA-SESION.md`](docs/CAJA-SESION.md).

- La caja dura **3 horas exactas** desde `openedAt`; el vencimiento queda persistido en `expiresAt` y el hub lo publica
  en `policy.durationMs` (el cliente no define su propia duración).
- Vender, imprimir, vaciar el carrito o recargar la página **no** cierra la caja ni renueva el vencimiento.
- Solo termina la caja por **vencimiento de 3 horas** o por **cierre manual**.
- `POST /api/cash/session/close` con `{"reason":"timeout"}` **no cierra una caja que sigue vigente**: responde
  `{"closed":false,"expired":false}` y la caja sigue abierta.
- Una venta con la caja vencida se rechaza con `409` y pide una apertura nueva.
- Cada evento de caja (apertura, venta, cierre, vencimiento, cobro rechazado) queda registrado en la bitácora `[caja]`.

```bash
node Scripts/prueba-caja.mjs   # verificación integral del ciclo de caja (archivo de datos aislado)
```

## Cobro por menor o por mayor

Cada venta exige `saleType`:

- `retail` (alias `menor` / `minorista`): usa `product.price`.
- `wholesale` (alias `mayor` / `mayorista`): usa `product.wholesalePrice`.

El precio se resuelve siempre en el servidor a partir del catálogo; el cliente nunca envía precios. El descuento manual se aplica sobre ese precio base. Si el producto no tiene `wholesalePrice`, el hub deriva el 60% del minorista.

```bash
curl -X POST http://127.0.0.1:8787/api/sales -H 'Content-Type: application/json' \
  -d '{"client":"Cliente","paymentMethod":"efectivo","saleType":"wholesale","items":[{"productId":1,"quantity":2}]}'
```

## Codigo de barras: criterio unico Stock <-> Caja

El **codigo de barras** es la referencia para encontrar un producto (escáner, cámara o teclado). El SKU interno no se
usa para buscar ni se escribe en las interfaces. Stock, Caja y el hub comparten la misma normalizacion: el codigo se
trata como texto (se conservan los ceros iniciales), se limpian los caracteres invisibles del lector y la comparacion
es exacta.

Detalle completo en [`docs/CODIGO-BARRAS.md`](docs/CODIGO-BARRAS.md).

```bash
curl "http://127.0.0.1:8787/api/products/barcode?code=700306604208"
```

## API

- `GET /api/health`
- `GET /api/printing/status`
- `POST /api/printing/tickets`
- `POST /api/printing/test`
- `GET|POST /api/products`
- `GET|PATCH|DELETE /api/products/:id`
- `GET /api/products/barcode?code=...` (busqueda canonica por codigo de barras)
- `GET /api/products/code?code=...`
- `POST /api/products/prices-bulk`
- `GET|POST /api/sales`
- `GET /api/sales/ranking`
- `GET /api/inventory-movements`
- `GET /api/operators`
- `GET /api/cash/session`
- `POST /api/cash/session/open`
- `POST /api/cash/session/close`
- `GET|POST /api/cash/movements`
- `GET /api/dashboard`
- `POST /api/demo/reset`
