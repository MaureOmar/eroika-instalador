# EROika · instalador para Windows

Paquetes de instalación de **EROika** para la PC de caja con Windows 10/11: hub local, apps de Caja y Stock, impresora
térmica **Xprinter XP-80 (EML POS-80C)** y arranque automático con Windows.

## Descargas

| Paquete | Tamaño | Cuándo usarlo |
| --- | --- | --- |
| [`EROika-Para-Windows.zip`](releases/latest/download/EROika-Para-Windows.zip) | ~7 MB | Siempre. Si la PC no tiene Node.js, el instalador lo descarga solo |
| [`EROika-Para-Windows-Offline.zip`](releases/latest/download/EROika-Para-Windows-Offline.zip) | ~42 MB | Cuando no hay internet: trae Node.js portable incluido |

## Cómo se instala

1. Descargá el paquete desde la app de Caja (menú lateral → **Instalar en esta PC**) o desde este repo.
2. Descomprimí el `.zip`.
3. Doble clic en `INSTALAR.bat` → *Más información → Ejecutar de todas formas*.
4. Confirmá con `S` y seguí las instrucciones.

El instalador comprueba los requisitos, resuelve Node.js, instala el hub local, detecta la impresora, configura el
inicio automático y verifica la conexión e impresión (con confirmación antes de gastar papel).

**No hace falta ser administrador.** Instrucciones completas: [`docs/INSTALACION-WINDOWS.md`](https://github.com/MaureOmar/EROika-Local-Hub/blob/main/docs/INSTALACION-WINDOWS.md).

## Generar los paquetes

```bash
bash Scripts/empaquetar-windows.sh
```

Genera los dos `.zip` en `/home/omar/Escritorio`. Requiere el repo de `eroika-local-hub` y los `dist` compilados de
Caja y Stock.
