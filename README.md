# EROika · instalador para Windows

Paquetes de instalación de **EROika** para la PC de caja con Windows 10/11: hub local, apps de Caja y Stock, impresora
térmica **Xprinter XP-80 (EML POS-80C)** y arranque automático con Windows.

## Descargas

Todas las descargas son desde la **última versión** (`latest`):

| Paquete | Tamaño | Cuándo usarlo |
| --- | --- | --- |
| [`EROika-Caja-Windows-Setup.exe`](releases/latest/download/EROika-Caja-Windows-Setup.exe) | **1,9 MB** | App de escritorio de Caja. Doble clic → instalar. |
| [`EROika-Para-Windows.zip`](releases/latest/download/EROika-Para-Windows.zip) | ~11 MB | El servicio de impresión. Si la PC no tiene Node.js, el instalador lo descarga solo. |
| [`EROika-Para-Windows-Offline.zip`](releases/latest/download/EROika-Para-Windows-Offline.zip) | ~42 MB | Igual que el anterior pero sin internet: trae Node.js portable. |
| [`EROika-Impresora.zip`](releases/latest/download/EROika-Impresora.zip) | ~4,6 MB | Driver oficial de la impresora térmica (Xprinter). |

## Cómo se instala

### La app de Caja (lo principal)

1. Bajá `EROika-Caja-Windows-Setup.exe` (1,9 MB).
2. Doble clic → *Instalar*. Queda en el escritorio y en el menú Inicio.
3. Si Windows avisa que la app no está firmada: *Más información → Ejecutar de todas formas*.

### El servicio de impresión (para ticket automático)

1. Bajá `EROika-Para-Windows.zip` (o el *Offline* si la PC no tiene internet).
2. **Extraé primero el `.zip`** (no lo ejecutes desde adentro: el instalador lo detecta y te avisa).
3. Doble clic en `INSTALAR.bat` → *Más información → Ejecutar de todas formas*.
4. Confirmá con `S` y seguí las instrucciones.

El instalador comprueba los requisitos, resuelve Node.js, instala el hub local, configura el inicio automático y
verifica la conexión.

### La impresora

1. Extraé `EROika-Impresora.zip`.
2. Doble clic en `INSTALAR-IMPRESORA.bat`.

Instala el driver oficial de Xprinter y crea la cola `EMLPOS-80C` en el puerto `USB001`.

**No hace falta ser administrador** para el servicio de impresión. Instrucciones completas:
[`docs/INSTALACION-WINDOWS.md`](https://github.com/MaureOmar/EROika-Local-Hub/blob/main/docs/INSTALACION-WINDOWS.md).

## Impresión

- Con el **servicio de impresión** instalado: el ticket sale solo al cobrar.
- Sin él: en la app, *Ventas → Imprimir con Windows* abre el diálogo de Windows.

Si la impresora no responde, el cobro **no se bloquea**: la app genera el PDF de respaldo y el ticket se puede
reimprimir desde el historial.

## Generar los paquetes

```bash
bash Scripts/empaquetar-windows.sh
```

Genera los `.zip` en `/home/omar/Escritorio`. Requiere el repo de `eroika-local-hub` y los `dist` compilados de
Caja y Stock.
