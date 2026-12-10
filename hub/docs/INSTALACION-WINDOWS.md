# EROika · instalación en la PC de caja (Windows 10/11)

Este documento describe cómo instalar EROika en la PC del local: hub local, apps de Caja y Stock, impresora térmica
Xprinter XP-80 y arranque automático con Windows.

## Qué se necesita

| Requisito | Cómo se resuelve |
| --- | --- |
| Windows 10 o superior | lo comprueba el instalador |
| **Node.js ≥ 18.17** | **el instalador lo resuelve solo** (del sistema, portable incluido o descargado de nodejs.org) |
| Impresora térmica Xprinter XP-80 (EML POS-80C) por USB | con el **driver oficial del fabricante** instalado |
| Conexión a internet | para usar Caja desde Vercel y Supabase (no hace falta para instalar) |

No hace falta ser administrador: la instalación es por usuario y no pide permisos elevados.

## Descarga

Desde la app de Caja (en `https://caja-registradora-gestora.vercel.app/`) hay dos accesos:

- **«Instalar en esta PC»** (menú lateral) y **«Instalador para Windows»** (en el estado de la impresora)
  → descargan `EROika-Para-Windows.zip` (~7 MB): el instalador baja Node.js automáticamente si la PC no lo tiene.
- **Instalador sin conexión** → `EROika-Para-Windows-Offline.zip` (~42 MB): trae Node.js incorporado para instalar
  **sin internet**.

Los dos paquetes se publican en el GitHub Release público:
`https://github.com/MaureOmar/eroika-instalador/releases`

## Instalación paso a paso

1. **Descargá** el paquete desde Caja (o desde el Release).
2. **Descomprimí** el `.zip` en una carpeta (por ejemplo el Escritorio).
3. **Doble clic en `INSTALAR.bat`**.
   - Windows mostrará *«Windows protegió tu PC»*: presioná **Más información → Ejecutar de todas formas**.
     Es la confirmación normal para instaladores sin firmar digitalmente.
4. **Confirmá** con `S` cuando el instalador pregunte si querés continuar.
5. El instalador:
   - comprueba Windows 10/11;
   - resuelve **Node.js** (del sistema → portable incluido → descarga automática);
   - instala en `C:\EROika` (o en `%LOCALAPPDATA%\EROika` si Windows no permite crear la carpeta);
   - copia el hub local y las apps compiladas de Caja y Stock;
   - **detecta la impresora** y la configura en el `.env` (descarta las virtuales: *Microsoft Print to PDF*, *XPS*,
     *Fax*, *OneNote*);
   - deja el **inicio automático** con Windows y un acceso directo en el Escritorio;
   - **verifica** que el hub responda y que la impresora esté disponible;
   - pregunta **«¿Querés imprimir un ticket de prueba ahora? (s/n)»** — confirmá para comprobar la impresora en papel.
6. **Listo**: abrí la app y empezá a cobrar.

## Qué instala y dónde

| Qué | Dónde |
| --- | --- |
| Hub local (servicio de impresión y apps) | `C:\EROika\hub` (o `%LOCALAPPDATA%\EROika\hub`) |
| App de Caja | `C:\EROika\caja` |
| App de Stock | `C:\EROika\stock` |
| Configuración | `C:\EROika\hub\.env` (sin secretos: solo la clave pública de Supabase) |
| Arranque automático | tarea programada «EROika Impresion» (al iniciar la sesión) + «EROika Impresion - Vigilancia» (cada 5 min) |
| Acceso directo | Escritorio → `EROika.lnk` |

## El hub corre en segundo plano (sin ventana)

El hub de impresión es el que habla con la impresora. Se ejecuta **sin ventana** y arranca solo con Windows:

- No hay que abrir ninguna consola ni dejar nada a la vista: lo levanta una tarea programada al iniciar la sesión.
- **Si se muere, vuelve solo** (la vigilancia lo relanza cada 5 minutos).
- La app de Caja muestra su estado (**«Servicio de impresión disponible»**) — esa es la forma de saber que está corriendo.
- Si se detiene, la caja sigue funcionando (las ventas se registran en Supabase) pero **no salen los tickets**: se reenvían después desde el historial.

Para administrarlo:

| Qué querés hacer | Cómo |
| --- | --- |
| Saber si está corriendo | `curl http://127.0.0.1:8787/api/health` o mirá la banda de impresión en Caja |
| Detenerlo (para actualizar o desinstalar) | doble clic en `C:\EROika\detener-eroika.bat` — **queda detenido** hasta que lo vuelvas a iniciar |
| Iniciarlo | doble clic en el acceso directo `EROika` del Escritorio (o `C:\EROika\iniciar-eroika.vbs`) |
| Ver qué pasó | `type C:\EROika\hub\data\hub.log` |
| Verlo en consola (soporte) | `C:\EROika\iniciar-eroika.bat` |
| Diagnóstico completo | `powershell -ExecutionPolicy Bypass -File C:\EROika\diagnostico.ps1` |

No hace falta que ninguna ventana quede abierta.

## Actualizar sin reinstalar desde cero

No borres `C:\EROika` ni desinstales: bajá el paquete nuevo, descomprimilo y ejecutá `INSTALAR.bat` **por encima** del instalado. El instalador reemplaza el código, conserva tu `.env` y deja todo actualizado (también repara instalaciones antiguas que quedaron con el código duplicado).

Al terminar muestra la **versión instalada**: revisá que coincida con la del paquete que bajaste.

En Windows el hub imprime con `WritePrinter` + `DATATYPE=RAW` (`winspool.drv`): **el mismo ticket** ESC/POS que en
Linux y la misma espera de 400 ms, sin CUPS y sin tocar el driver de la impresora.

## Verificación manual

```powershell
curl http://127.0.0.1:8787/api/health
curl http://127.0.0.1:8787/api/printing/status
curl -X POST http://127.0.0.1:8787/api/printing/test
```

En `api/printing/status` debe verse:

- `device`: el nombre exacto de la impresora (por ejemplo `Xprinter XP-80 (POS-80C)`);
- `transport`: `windows-spooler`;
- `available`: `true`;
- `usb.vendor` / `usb.product`: `0483` / `5743` (verificado contra el dispositivo USB real).

## Caja desde Vercel

La app principal se usa desde `https://caja-registradora-gestora.vercel.app/`. El navegador de la PC de caja se
comunica con el hub local en `http://127.0.0.1:8787` para imprimir los tickets. Si tu navegador bloqueara esa
comunicación, abrí la copia local que sirve el hub en `http://127.0.0.1:8787/` (mismo POS, sin depender de internet).

## Diagnóstico de impresión

Si el ticket no sale, ejecutá el diagnóstico que viene en el paquete y pasame el informe que deja en el Escritorio:

```powershell
powershell -ExecutionPolicy Bypass -File diagnostico.ps1
# o también, para sacar un ticket de prueba por el hub:
powershell -ExecutionPolicy Bypass -File diagnostico.ps1 -PruebaTicket
```

Revisa, en este orden: dónde está instalado EROika y sus archivos · Node.js · si el hub responde · el estado de la
impresora · las impresoras de Windows con su driver y puerto · el servicio Spooler · **una prueba directa de
`WritePrinter` que aísla el hub del spooler** · los procesos activos. El resultado se guarda en
`Escritorio\eroika-diagnostico-impresion.txt`.

Si la prueba directa de `WritePrinter` funciona pero el hub no imprime, el problema está en el hub. Si tampoco sale
con `WritePrinter`, el problema está en el driver o en la cola de impresión de Windows.

## Problemas frecuentes

| Síntoma | Qué hacer |
| --- | --- |
| «Windows protegió tu PC» al abrir `INSTALAR.bat` | *Más información → Ejecutar de todas formas* |
| El estado de la impresora dice que no hay impresora POS | Conectá la impresora por USB, instalala en *Impresoras y escáneres* y volvé a ejecutar `INSTALAR.bat` |
| Aparece *Microsoft Print to PDF* en vez de la Xprinter | Elegí la impresora a mano: `INSTALAR.bat` → `instalar.ps1 -Printer "Xprinter XP-80 (POS-80C)"` |
| El ticket sale corto o con caracteres raros | Probá con el driver oficial del fabricante y revisá `POST /api/printing/diagnostico` (3 bloques de prueba) |
| No imprime pero la venta quedó registrada | La venta no se duplica: usá **Reimprimir ticket térmico** desde el historial |
| El hub no arranca con Windows | Revisá que el acceso directo exista en la carpeta de inicio (`shell:startup`) |

## Desinstalación

```powershell
powershell -ExecutionPolicy Bypass -File instalar.ps1 -Desinstalar
```

Elimina los accesos directos y las carpetas de instalación. Después podés borrar la carpeta del instalador.

## Reglas del proyecto

El ticket térmico (ESC/POS, CP850, `CR+LF`, corte `ESC d 4` + `GS V 0`) y la espera de 400 ms están **congelados** en
`docs/IMPRESION-OFICIAL.md` y protegidos por `test/impresion-oficial.test.js`. La selección de impresora en Windows
está protegida por `test/printing-windows.test.js`.
