@echo off
title EROika - Instalador
setlocal
cd /d "%~dp0"

rem Si se ejecuta desde adentro del .zip (WinRAR, 7-Zip o el explorador de
rem Windows) solo se extrae ESTE archivo y falta el resto del paquete.
if not exist "%~dp0instalar.ps1" goto :zip_no_extraido

echo.
echo ============================================
echo   EROika - Instalador para Windows
echo ============================================
echo.
echo  Este instalador va a:
echo    1. Comprobar los requisitos de esta PC
echo    2. Instalar o proveer Node.js si hace falta
echo    3. Instalar el hub local y las apps de Caja y Stock
echo    4. Detectar la impresora termica Xprinter
echo    5. Configurar el inicio automatico con Windows
echo    6. Verificar la conexion y la impresion
echo.
echo  IMPORTANTE: esto NO instala drivers de la impresora. Windows ya la
echo  reconoce solo al enchufarla. Esto instala el servicio que imprime
echo  solo y en segundo plano (opcional): la pagina de Caja ya imprime
echo  sin esto, usando el dialogo de impresion de Windows.
echo.
echo  No hace falta ser administrador ni instalar nada mas.
echo.

choice /C SI /N /M "Queres continuar con la instalacion? (S=si, I=no): "
if errorlevel 2 goto :salir

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0instalar.ps1" %*
if %errorlevel% neq 0 (
    echo.
    echo [ERROR] La instalacion no se completo.
    echo Si el problema sigue, hace clic derecho sobre ESTE archivo,
    echo elige "Ejecutar como administrador" y proba de nuevo.
)
goto :fin

:zip_no_extraido
echo.
echo ============================================
echo   FALTA EXTRAER EL PAQUETE
echo ============================================
echo.
echo  No se encontro instalar.ps1 al lado de este archivo.
echo.
echo  Eso pasa cuando se hace doble clic sobre INSTALAR.bat DENTRO del .zip
echo  (con WinRAR, 7-Zip o el explorador de Windows): esos programas extraen
echo  SOLO ese archivo a una carpeta temporal y falta el resto del paquete.
echo.
echo  SOLUCION:
echo    1. Hace clic derecho sobre el archivo .zip
echo    2. Elegi "Extraer aqui" (o "Extraer en EROika-Para-Windows\")
echo    3. Abri la carpeta que quedo y ejecuta desde ahi el INSTALAR.bat
echo.
echo  IMPORTANTE: este instalador NO instala drivers de la impresora: Windows
echo  ya la reconoce solo al enchufarla. Si la impresora ya imprime desde
echo  la pagina de Caja, no hace falta instalar nada.
echo.
pause
exit /b 1

:salir
echo.
echo Instalacion cancelada.

:fin
echo.
pause
