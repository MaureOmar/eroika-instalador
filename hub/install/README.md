# EROika · instalación por sistema operativo

La impresión oficial de EROika es **USB directo**: se escriben los bytes ESC/POS en el dispositivo USB y se espera
400 ms con el puerto abierto antes de cerrarlo (`docs/IMPRESION-OFICIAL.md`). No hay spooler, ni cola, ni CUPS en el
camino de impresión.

## Estado

| Sistema | Estado | Installador |
| --- | --- | --- |
| Linux (systemd) | **Listo y verificado** | `linux/instalar.sh` |
| Windows 10/11 | **Listo; pendiente de verificación en hardware real** | `windows/instalar.ps1` (+ `windows/INSTALAR.bat`) |
| macOS | **Pendiente de hardware real** | — |

No se declara soporte multiplataforma hasta probarlo en una POS-80C física.

## Linux (hecho)

`sudo bash install/linux/instalar.sh` deja la compu lista: grupo `eroika`, regla udev para `0483:5743`, Node portable,
apps compiladas servidas por el hub (`/app/`, `/stock/`), servicio `eroika-hub` que arranca con la compu e ícono de
escritorio.

El servicio corre con `SupplementaryGroups=eroika`; por eso el hub escribe en `/dev/usb/lpN` aunque el usuario que
abrió sesión no tenga el grupo activo todavía.

## Windows (listo, pendiente de hardware real)

`usblp` es un driver **solo de Linux**: en Windows no existe `/dev/usb/lpN`. El camino implementado escribe **el mismo
payload** ESC/POS en el **spooler de Windows** con `WritePrinter` + `DATATYPE=RAW` (`windows/imprimir.ps1`,
`winspool.drv`), y respeta el mismo `EROIKA_PRINTER_SETTLE_MS=400`. No se toca el driver de la impresora y no hace
falta libusb ni WinUSB.

```powershell
powershell -ExecutionPolicy Bypass -File install\windows\instalar.ps1
powershell -ExecutionPolicy Bypass -File install\windows\instalar.ps1 -Printer "Xprinter XP-80 (POS-80C)"
```

El instalador:

- exige **Node.js ≥ 18.17** (se instala aparte desde https://nodejs.org, LTS);
- detecta las impresoras instaladas (`Get-Printer`), descarta las virtuales (`Microsoft Print to PDF`, `XPS`,
  `Fax`, `OneNote`) y elige la POS por nombre exacto, patrón (`Xprinter`/`XP-80`/`POS-80`) o unicidad física;
- escribe en `C:\EROika\hub\.env` el nombre exacto de la impresora + `EROIKA_PRINTER_TRANSPORT=local` +
  `EROIKA_PRINTER_SETTLE_MS=400`, **sin secretos** (solo la clave publicable de Supabase);
- copia el hub (`src/`, `package.json`, `imprimir.ps1`) y las apps compiladas a `C:\EROika\{hub,caja,stock}`;
- deja acceso directo en el escritorio e inicio automático con la sesión de Windows;
- **nunca** usa CUPS: si la impresora no está, responde con un error claro y la venta queda registrada.

Requisito del hardware: **driver oficial del fabricante (Xprinter XP-80)**, que acepta trabajos RAW. El driver
`Generic / Text Only` puede funcionar pero el spooler a veces reescribe los bytes: validar con el ticket de
diagnóstico (`POST /api/printing/diagnostico`).

El spooler de Windows no es un canal USB crudo: conserva el driver de la impresora instalada y permite que otras
aplicaciones sigan imprimiendo en ella. El precio es una latencia algo mayor que la escritura directa de Linux.

## macOS (pendiente)

- macOS tampoco tiene `usblp`; la impresora se expone por CUPS y el USB crudo por IOKit.
- El acceso USB como usuario normal requiere un **filtro de dispositivo IOKit** en `/etc/devices.plist` (privilegios
  de administrador) para el `0483:5743`.
- Instalación prevista: `install/macos/instalar.sh` con `launchd` (LaunchAgent o LaunchDaemon), filtro IOKit y el
  transporte `libusb` con el mismo payload y la misma espera de 400 ms.

## Regla del proyecto

El payload del ticket (ESC/POS, CP850, `CR+LF`, corte `ESC d 4` + `GS V 0`) y la espera de 400 ms son **la misma
configuración en todos los sistemas**. Lo único que cambia es cómo se llega a la impresora: `/dev/usb/lpN` en Linux y
`WritePrinter` + `RAW` en el spooler de Windows. El mecanismo oficial de Linux queda congelado y protegido por
`test/impresion-oficial.test.js`; la selección de impresora en Windows queda protegida por
`test/printing-windows.test.js`.
