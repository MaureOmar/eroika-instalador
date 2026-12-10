@echo off
title EROika - Instalar impresora
cd /d "%~dp0"

if not exist "%~dp0instalar-impresora.ps1" goto falta

echo.
echo ============================================
echo   EROika - Instalar la impresora
echo ============================================
echo.
echo  Instala la impresora termica con el driver que YA trae Windows.
echo  No descarga nada y no necesita internet.
echo.
echo  Si Windows pide permisos, acepta con SI.
echo.

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0instalar-impresora.ps1" -PruebaTicket

echo.
echo ============================================
echo   TERMINO
echo ============================================
echo.
echo  Informe: Escritorio\eroika-reparacion-impresora.txt
echo  Impresoras instaladas ahora en este equipo:
powershell -NoProfile -Command "Get-Printer | ForEach-Object { '    * ' + $_.Name }"
echo.
echo  Presiona una tecla para cerrar esta ventana.
pause >nul
exit /b 0

:falta
echo.
echo ============================================
echo   FALTA EXTRAER EL PAQUETE
echo ============================================
echo.
echo  No se encontro instalar-impresora.ps1 al lado de este archivo.
echo  Eso pasa cuando se hace doble clic DENTRO del .zip: esos programas
echo  extraen solo ese archivo a una carpeta temporal.
echo.
echo  SOLUCION: clic derecho sobre el .zip y elegi "Extraer aqui".
echo  Despues ejecuta este archivo desde la carpeta que quedo.
echo.
echo  Presiona una tecla para cerrar esta ventana.
pause >nul
exit /b 1
