# EROika - Reparador de impresora para Windows 10/11
#
# Uso:  powershell -ExecutionPolicy Bypass -File instalar-impresora.ps1 [-PruebaTicket]
#
# Sirve para cuando la impresora hace el ruido de conexion al enchufarla pero
# NO aparece en la lista de impresoras de Windows.
#
# No busca por un numero de serie de fabricante: MIRA TODO lo que hay enchufado
# por USB y clasifica que es cada cosa, asi funciona con cualquier Xprinter.

param(
    [string]$PrinterName = "Xprinter XP-80 (POS-80C)",
    [string]$VendorId = "",
    [string]$ProductId = "",
    [switch]$PruebaTicket,
    [string]$InstallDir = ""
)

$ErrorActionPreference = "Continue"

# Instalar una impresora en Windows pide permisos de administrador. Si no los
# hay, se vuelve a abrir a si mismo como administrador y este proceso termina.
$esAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $esAdmin) {
    Write-Host ""
    Write-Host "  Se necesitan permisos de administrador para instalar la impresora." -ForegroundColor Yellow
    Write-Host "  Acepta la ventana de Windows que va a aparecer (Si)." -ForegroundColor Yellow
    Write-Host "  Se abrira UNA VENTANA NUEVA con la instalacion: no la cierres." -ForegroundColor Yellow
    Write-Host ""
    $argumentos = "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`""
    if ($PruebaTicket) { $argumentos += " -PruebaTicket" }
    if ($InstallDir -ne "") { $argumentos += " -InstallDir `"$InstallDir`"" }
    try {
        Start-Process -FilePath "powershell.exe" -ArgumentList $argumentos -Verb RunAs -ErrorAction Stop
    } catch {
        Write-Host "  No se pudieron pedir los permisos: $($_.Exception.Message)" -ForegroundColor Red
        Write-Host "  Hace clic derecho sobre el archivo y elegi 'Ejecutar como administrador'." -ForegroundColor Red
    }
    Write-Host "  Presiona una tecla para cerrar esta ventana."
    $null = $Host.UI.RawUI.ReadKey("NoEcho,IncludeKeyDown")
    exit 0
}

$reporte = @()
function linea($texto) {
    $reporte += $texto
    Write-Host $texto
}

linea "=========================================================================="
linea "EROika - Diagnostico y reparacion de la impresora"
linea "Fecha: $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')"
linea "=========================================================================="
linea ""

# --------------------------------------------------------------------------
# 1. TODO lo enchufado por USB, con identificadores
# --------------------------------------------------------------------------
linea "1) DISPOSITIVOS USB CONECTADOS EN ESTA PC"
$usbTodo = @()
try {
    $usbTodo = @(Get-CimInstance Win32_PnPEntity | Where-Object { $_.DeviceID -and $_.DeviceID -match '^USB\\' })
} catch {
    linea "   [FALLA] no se pudo leer la lista de dispositivos: $($_.Exception.Message)"
}

if ($usbTodo.Count -eq 0) {
    linea "   [NO HAY NADA] Windows no ve ningun dispositivo USB conectado."
    linea "   -> Proba OTRO CABLE USB (muchos cargan energia pero no mandan datos)"
    linea "   -> Proba OTRO PUERTO USB"
    linea "   -> Que la impresora este ENCENDIDA"
} else {
    foreach ($d in $usbTodo) {
        $ids = ""
        if ($d.DeviceID -match '(VID_[0-9A-Fa-f]{4}).*?(PID_[0-9A-Fa-f]{4})') {
            $ids = "$($Matches[1]) $($Matches[2])"
        }
        linea "   - $($d.Name)"
        linea "       ID: $($ids)  Clase: $($d.PNPClass)  Servicio: $($d.Service)"
        if ($d.ConfigManagerErrorCode -and $d.ConfigManagerErrorCode -ne 0) {
            linea "       PROBLEMA: codigo $($d.ConfigManagerErrorCode)"
        }
    }
}
linea ""

# --------------------------------------------------------------------------
# 2. Cual es la impresora (clasificacion, sin depender del fabricante)
# --------------------------------------------------------------------------
linea "2) IDENTIFICACION DE LA IMPRESORA"
$impresoraUsb = @()
$puertoSerie = @()
$desconocidos = @()

foreach ($d in $usbTodo) {
    $servicio = [string]$d.Service
    $clase = [string]$d.PNPClass
    $nombre = [string]$d.Name
    if ($servicio -match '(?i)^usbprint$' -or $clase -match '(?i)^printer$') {
        $impresoraUsb += $d
    } elseif ($clase -match '(?i)^ports$' -or $servicio -match '(?i)(usbser|ftdibus|ch34|silabser|prolific)') {
        $puertoSerie += $d
    } elseif ($nombre -match '(?i)(xprinter|printer|impresora|pos|receipt|escpos|thermal)') {
        $desconocidos += $d
    } elseif ($d.ConfigManagerErrorCode -eq 28) {
        $desconocidos += $d
    }
}

# El nombre real del aparato (ej: EMLPOS-80C) se usa para crear la cola:
# cada fabricante lo llama distinto y no hay que forzar un nombre fijo.
$nombreDetectado = ""
$dispositivoImpresora = $null
if ($impresoraUsb.Count -gt 0) { $dispositivoImpresora = $impresoraUsb[0] }
elseif ($desconocidos.Count -gt 0) { $dispositivoImpresora = $desconocidos[0] }
if ($dispositivoImpresora) {
    $nombreDetectado = ([string]$dispositivoImpresora.Name).Trim()
    if ($nombreDetectado) {
        linea "   Nombre real del aparato: $nombreDetectado"
        # Se usa ese nombre para la impresora que se cree en Windows.
        $PrinterName = $nombreDetectado
    }
}

if ($impresoraUsb.Count -gt 0) {
    linea "   [ES IMPRESORA USB] Windows la ve como impresora:"
    foreach ($d in $impresoraUsb) { linea "     * $($d.Name)" }
} elseif ($puertoSerie.Count -gt 0) {    linea "   [ESTA EN MODO SERIE] Windows la ve como PUERTO SERIE, no como impresora:"
    foreach ($d in $puertoSerie) { linea "     * $($d.Name) (servicio $($d.Service))" }
    linea "   La impresora esta configurada en modo serie. Hay que cambiarla a modo"
    linea "   IMPRESORA / USB Printer / ESC-POS. En las Xprinter se hace asi:"
    linea "     1. Apaga la impresora"
    linea "     2. Mantene presionado el boton FEED y encendela sin soltarlo"
    linea "     3. Suelta cuando empiece a imprimir: saca el papel del test"
    linea "     4. Volve a enchufar el USB: ahora Windows la ve como impresora"
} elseif ($desconocidos.Count -gt 0) {
    linea "   [DISPOSITIVO DESCONOCIDO] Windows ve algo pero no sabe que es:"
    foreach ($d in $desconocidos) { linea "     * $($d.Name) (problema $($d.ConfigManagerErrorCode))" }
    linea "   Suele pasar cuando la impresora quedo en modo serie o falta el driver."
    linea "   Proba el modo impresora (FEED + encender, ver arriba)."
} else {
    linea "   [NO DETECTADA] No se ve ningun dispositivo que parezca la impresora."
    linea "   -> Otro cable USB (el mas probable)"
    linea "   -> Otro puerto USB"
    linea "   -> Impresora encendida"
}
linea ""

# --------------------------------------------------------------------------
# 3. Impresoras y puertos instalados
# --------------------------------------------------------------------------
linea "3) IMPRESORAS Y PUERTOS DE WINDOWS"
$impresoras = @()
try { $impresoras = @(Get-Printer -ErrorAction SilentlyContinue) } catch {}
$puertos = @()
try { $puertos = @(Get-PrinterPort -ErrorAction SilentlyContinue) } catch {}

foreach ($p in $puertos) {
    $marca = ""
    if ($p.Name -match '^USB\d') { $marca = "  <- puerto de impresora USB" }
    linea "   Puerto: $($p.Name)$marca"
}
foreach ($i in $impresoras) {
    linea "   Impresora: $($i.Name) | driver: $($i.DriverName) | puerto: $($i.PortName) | estado: $($i.PrinterStatus)"
}

$usbPort = $puertos | Where-Object { $_.Name -match '^USB\d' } | Select-Object -First 1
$instalada = $impresoras | Where-Object { $_.Name -ieq $PrinterName } | Select-Object -First 1
linea ""

# --------------------------------------------------------------------------
# 4. Reparacion
# --------------------------------------------------------------------------
linea "4) REPARACION"

# 4a. Driver oficial de Xprinter incluido en el paquete: se instala en silencio
# con pnputil (no descarga nada ni pide nada al usuario).
$driverDir = Join-Path $PSScriptRoot "driver"
$infs = @()
if (Test-Path $driverDir) {
    $infs = @(Get-ChildItem -Path $driverDir -Filter "*.inf" -Recurse -ErrorAction SilentlyContinue)
}
if ($infs.Count -gt 0) {
    foreach ($inf in $infs) {
        linea "   Instalando driver incluido: $($inf.Name)"
        $salidaPnp = & pnputil.exe /add-driver "$($inf.FullName)" /install 2>&1 | Out-String
        foreach ($l in ($salidaPnp -split "`r?`n")) {
            if ($l.Trim()) { linea "     $($l.Trim())" }
        }
    }
} else {
    linea "   [AVISO] no se encontro la carpeta driver\ junto a este archivo."
    linea "           Se intentara con el driver generico de Windows."
}

# Se vuelve a listar: instalar el driver puede crear la impresora sola.
$impresoras = @()
try { $impresoras = @(Get-Printer -ErrorAction SilentlyContinue) } catch {}
$puertos = @()
try { $puertos = @(Get-PrinterPort -ErrorAction SilentlyContinue) } catch {}
$usbPort = $puertos | Where-Object { $_.Name -match '^USB\d' } | Select-Object -First 1
$instalada = $impresoras | Where-Object { $_.Name -ieq $PrinterName } | Select-Object -First 1
if (-not $instalada) {
    # El driver oficial crea la cola con el nombre del modelo ("Xprinter XP-80").
    $instalada = $impresoras | Where-Object { $_.Name -match '(?i)xprinter' } | Select-Object -First 1
    if ($instalada) { linea "   Windows creo la impresora con el nombre: $($instalada.Name)" }
}
if (-not $instalada -and $nombreDetectado) {
    $instalada = $impresoras | Where-Object { $_.Name -ieq $nombreDetectado } | Select-Object -First 1
    if ($instalada) { linea "   Windows creo la impresora: $($instalada.Name)" }
}

if ($instalada) {
    linea "   [OK] impresora instalada: '$($instalada.Name)' en el puerto $($instalada.PortName)"
    linea "   Ya deberia aparecer en Impresoras y escaneres y usarse desde la pagina."
} elseif (-not $usbPort) {
    linea "   [FALTA] no hay puerto USB de impresion disponible en Windows."
    linea "   Windows solo crea ese puerto cuando reconoce la impresora."
    linea "   Mira el punto 2: casi siempre es el cable USB o el modo serie."
} else {
    linea "   Puerto USB disponible: $($usbPort.Name)"
    # Primero el driver del fabricante, y si no el generico de Windows.
    $driver = $null
    try {
        $driver = Get-PrinterDriver -ErrorAction SilentlyContinue | Where-Object {
            $_.Name -match '(?i)xprinter'
        } | Select-Object -First 1
    } catch {}
    if (-not $driver) {
        try {
            $driver = Get-PrinterDriver -ErrorAction SilentlyContinue | Where-Object {
                $_.Name -match '(?i)generic' -and $_.Name -match '(?i)text'
            } | Select-Object -First 1
        } catch {}
    }
    if (-not $driver) {
        linea "   [FALLA] no hay ningun driver de impresora disponible en Windows."
    } else {
        if (-not $PrinterName) { $PrinterName = "Xprinter XP-80 (POS-80C)" }
        linea "   Driver a usar: $($driver.Name)"
        try {
            Add-Printer -Name $PrinterName -DriverName $driver.Name -PortName $usbPort.Name -ErrorAction Stop
            linea "   [OK] impresora '$PrinterName' instalada en $($usbPort.Name)."
            $instalada = Get-Printer -Name $PrinterName -ErrorAction SilentlyContinue
        } catch {
            linea "   [FALLA] Add-Printer: $($_.Exception.Message)"
            linea "   Solucion manual (sin descargar nada):"
            linea "     1. Configuracion -> Dispositivos -> Impresoras y escaneres"
            linea "     2. 'Agregar una impresora o escaner'"
            linea "     3. 'La impresora que quiero no esta en la lista'"
            linea "     4. 'Agregar una impresora local o de red con configuracion manual'"
            linea "     5. Puerto: $($usbPort.Name)   Driver: '$($driver.Name)'"
        }
    }
}
linea ""

# --------------------------------------------------------------------------
# 5. Prueba de impresion
# --------------------------------------------------------------------------
if ($PruebaTicket) {
    linea "5) TICKET DE PRUEBA"
    if (-not $instalada) {
        linea "   [OMITIDO] la impresora no esta instalada todavia."
    } else {
        $root = $InstallDir
        if (-not $root) {
            foreach ($candidata in @("C:\EROika", (Join-Path $env:LOCALAPPDATA "EROika"))) {
                if (Test-Path (Join-Path $candidata "hub\imprimir.ps1")) { $root = $candidata; break }
            }
        }
        if ($root) {
            $bytes = [byte[]](0x1b, 0x40) + [System.Text.Encoding]::ASCII.GetBytes("EROika - prueba de impresora`r`n") + [byte[]](0x1d, 0x56, 0x00)
            $tmp = Join-Path $env:TEMP "eroika-prueba-impresora.bin"
            [System.IO.File]::WriteAllBytes($tmp, $bytes)
            $salida = & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $root "hub\imprimir.ps1") -Printer $PrinterName -DataFile $tmp 2>&1
            $codigo = $LASTEXITCODE
            Remove-Item $tmp -Force -ErrorAction SilentlyContinue
            if ($codigo -eq 0) { linea "   [OK] la impresora acepto el ticket: $salida" }
            else { linea "   [FALLA] codigo $codigo : $salida" }
        } else {
            linea "   [OMITIDO] no se encontro el hub instalado."
            linea "   La pagina igual imprime con el boton 'Imprimir con Windows'."
        }
    }
    linea ""
}

linea "=========================================================================="
linea "Fin del diagnostico"
linea "=========================================================================="
linea "PASAME ESTE INFORME COMPLETO si algo quedo mal."

$destino = Join-Path ([Environment]::GetFolderPath("Desktop")) "eroika-reparacion-impresora.txt"
try {
    $reporte -join [Environment]::NewLine | Out-File -FilePath $destino -Encoding UTF8
    Write-Host ""
    Write-Host "Informe guardado en: $destino" -ForegroundColor Green
} catch {
    Write-Host "No se pudo guardar el informe en el Escritorio." -ForegroundColor Yellow
}
