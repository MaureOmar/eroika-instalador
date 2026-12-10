# EROika - Diagnostico de impresion (Windows 10/11)
#
# Uso:  powershell -ExecutionPolicy Bypass -File diagnostico.ps1
#       powershell -ExecutionPolicy Bypass -File diagnostico.ps1 -PruebaTicket
#
# Revisa la impresion de punta a punta y deja un informe en el Escritorio.
# No cambia configuracion: es solo lectura (salvo el ticket de prueba opcional).

param(
    [switch]$PruebaTicket,
    [string]$InstallDir = ""
)

$ErrorActionPreference = "Continue"
$hubPort = 8787
$reporte = @()
function linea($texto) {
    $reporte += $texto
    Write-Host $texto
}

linea "=========================================================================="
linea "EROika - Diagnostico de impresion"
linea "Fecha: $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')"
linea "=========================================================================="
linea ""

# --------------------------------------------------------------------------
# 1. Donde esta instalado EROika
# --------------------------------------------------------------------------
$rutas = @()
if ($InstallDir -ne "") { $rutas += $InstallDir }
$rutas += "C:\EROika"
$rutas += (Join-Path $env:LOCALAPPDATA "EROika")
$root = $null
foreach ($candidata in $rutas) {
    if ($candidata -and (Test-Path (Join-Path $candidata "hub\src"))) { $root = $candidata; break }
}
linea "1) INSTALACION"
if ($root) {
    linea "   Carpeta: $root"
    $hub = Join-Path $root "hub"

    # Version instalada: permite saber de un vistazo si la PC quedo actualizada.
    $version = "(sin VERSION.txt)"
    if (Test-Path (Join-Path $hub "VERSION.txt")) { $version = (Get-Content (Join-Path $hub "VERSION.txt") -Raw).Trim() }
    elseif (Test-Path (Join-Path $hub "package.json")) {
        try { $version = ((Get-Content (Join-Path $hub "package.json") -Raw | ConvertFrom-Json).version) } catch {}
    }
    linea "   Version instalada: $version"

    # Codigo anidado: bug de instalaciones viejas (Copy-Item anidaba src dentro
    # de src) y el hub seguia corriendo con el codigo anterior.
    if (Test-Path (Join-Path $hub "src\src")) {
        linea "   [FALLA] codigo anidado src\src: la ultima actualizacion NO se aplico."
        linea "           Solucion: volver a ejecutar INSTALAR.bat con el paquete nuevo (no borra nada)."
    } else {
        linea "   [OK] codigo del hub sin duplicados"
    }

    foreach ($archivo in @("src\server.js", "src\printing.js", "imprimir.ps1", "package.json", ".env")) {
        $completo = Join-Path $hub $archivo
        if (Test-Path $completo) {
            $info = Get-Item $completo
            linea "   [OK] $archivo ($([math]::Round($info.Length/1KB,1)) KB, $($info.LastWriteTime))"
        } else {
            linea "   [FALTA] $archivo"
        }
    }

    # Arranque automatico: tarea programada, carpeta de inicio y accesos.
    linea "   ARRANQUE AUTOMATICO"
    $tareas = @()
    foreach ($nombre in @("EROika Impresion", "EROika Impresion - Vigilancia")) {
        try {
            $t = Get-ScheduledTask -TaskName $nombre -ErrorAction SilentlyContinue
            if ($t) {
                $estado = $t.State
                $tareas += $nombre
                linea "   [OK] tarea '$nombre': $estado"
            }
        } catch {}
    }
    if ($tareas.Count -eq 0) {
        $startup = Join-Path ([Environment]::GetFolderPath("Startup")) "EROika.lnk"
        if (Test-Path $startup) {
            linea "   [OK] acceso directo de inicio de Windows (sin vigilancia)"
        } else {
            linea "   [FALLA] no hay tarea programada ni acceso de inicio: el hub NO arranca solo."
            linea "           Solucion: ejecutar INSTALAR.bat de nuevo."
        }
    }
    foreach ($atajo in @((Join-Path ([Environment]::GetFolderPath("Desktop")) "EROika.lnk"), (Join-Path $root "iniciar-eroika.vbs"), (Join-Path $root "detener-eroika.bat"))) {
        if (Test-Path $atajo) { linea "   [OK] $(Split-Path -Leaf $atajo)" } else { linea "   [FALTA] $(Split-Path -Leaf $atajo)" }
    }
    try {
        $proto = (Get-ItemProperty "HKCU:\Software\Classes\eroika\shell\open\command" -ErrorAction SilentlyContinue).'(default)'
        if ($proto) { linea "   [OK] protocolo eroika:// = $proto" } else { linea "   [AVISO] protocolo eroika:// no registrado (el boton 'Iniciar el hub' de la app no tendra efecto)" }
    } catch {}

    if (Test-Path (Join-Path $hub ".env")) {
        Get-Content (Join-Path $hub ".env") | ForEach-Object {
            $t = $_.Trim()
            if ($t -and -not $t.StartsWith('#')) {
                $k = ($t -split '=', 2)[0].Trim()
                $v = ($t -split '=', 2)[1].Trim()
                if ($k -match 'KEY|SECRET|TOKEN|PASSWORD') { $v = $v.Substring(0, [Math]::Min(8, $v.Length)) + '...' }
                linea "   .env  $k = $v"
            }
        }
    } else {
        linea "   [FALTA] .env del hub"
    }
} else {
    linea "   [FALTA] No se encontro EROika instalado."
}
linea ""

# --------------------------------------------------------------------------
# 2. Node.js
# --------------------------------------------------------------------------
linea "2) NODE.JS"
$systemNode = Get-Command node -ErrorAction SilentlyContinue
if ($systemNode) { linea "   Sistema: $(node -v) en $($systemNode.Source)" } else { linea "   Sistema: (no esta en el PATH)" }
if ($root) {
    $portable = Join-Path $root "node\node.exe"
    if (Test-Path $portable) { linea "   Portable: $portable" } else { linea "   Portable: (no incluido)" }
}
linea ""

# --------------------------------------------------------------------------
# 3. Hub local
# --------------------------------------------------------------------------
linea "3) HUB LOCAL (http://127.0.0.1:$hubPort)"
$hubOk = $false
try {
    $health = Invoke-WebRequest -Uri "http://127.0.0.1:$hubPort/api/health" -UseBasicParsing -TimeoutSec 4
    $hubOk = ($health.StatusCode -eq 200)
    linea "   [OK] responde: $($health.Content)"
} catch {
    linea "   [FALLA] no responde: $($_.Exception.Message)"
    linea "   El hub corre SIN VENTANA: revisa el registro $root\hub\data\hub.log"
    linea "   y arrancalo con el acceso directo 'EROika' del Escritorio (o $root\iniciar-eroika.vbs)."
    linea "   No hace falta volver a instalar."
}
if ($hubOk) {
    try {
        $estado = Invoke-WebRequest -Uri "http://127.0.0.1:$hubPort/api/printing/status" -UseBasicParsing -TimeoutSec 8
        linea "   Estado de impresion:"
        ($estado.Content | ConvertFrom-Json) | Get-Member -MemberType NoteProperty | ForEach-Object {
            $valor = ($estado.Content | ConvertFrom-Json).($_.Name)
            if ($valor -is [System.ValueType] -or $valor -is [string]) { linea "     $($_.Name) = $valor" }
            else { linea "     $($_.Name) = $($valor | ConvertTo-Json -Compress)" }
        }
    } catch {
        linea "   [FALLA] /api/printing/status: $($_.Exception.Message)"
    }
}
linea ""

# --------------------------------------------------------------------------
# 4. Impresoras instaladas
# --------------------------------------------------------------------------
linea "4) IMPRESORAS DE WINDOWS"
try {
    $impresoras = Get-Printer | Select-Object Name, DriverName, PortName, PrinterStatus, WorkOffline, JobCount
    foreach ($p in $impresoras) {
        $marca = ""
        if ($p.PortName -match '^(PORTPROMPT:|FILE:)') { $marca = "  <- VIRTUAL" }
        if ($p.Name -match '(?i)(xprinter|xp-?\d|pos-?\d)') { $marca = "  <- POS probable" }
        if ($p.PrinterStatus -match '(?i)(offline|error|paused|paperout|paperjam)') { $marca += "  <- NO LISTA" }
        if ($p.WorkOffline) { $marca += "  <- SIN CONEXION en Windows" }
        linea "   - $($p.Name) | driver: $($p.DriverName) | puerto: $($p.PortName) | estado: $($p.PrinterStatus) | trabajos: $($p.JobCount)$marca"
    }
} catch {
    linea "   [FALLA] no se pudieron listar: $($_.Exception.Message)"
}
$spooler = Get-Service -Name Spooler -ErrorAction SilentlyContinue
if ($spooler) { linea "   Servicio Spooler: $($spooler.Status)" } else { linea "   Servicio Spooler: (no encontrado)" }
linea ""

# --------------------------------------------------------------------------
# 5. WritePrinter directo (sin el hub)
# --------------------------------------------------------------------------
linea "5) PRUEBA DIRECTA DE WritePrinter (aisla el hub del spooler)"
if ($root -and (Test-Path (Join-Path $root "hub\imprimir.ps1"))) {
    $nombreImpresora = ""
    if ($root -and (Test-Path (Join-Path $root "hub\.env"))) {
        Get-Content (Join-Path $root "hub\.env") | ForEach-Object {
            if ($_ -match '^\s*EROIKA_PRINTER=(.+)$') { $nombreImpresora = $Matches[1].Trim() }
        }
    }
    if (-not $nombreImpresora) {
        $candidata = Get-Printer | Where-Object { $_.Name -match '(?i)(xprinter|xp-?\d|pos-?\d)' } | Select-Object -First 1
        if ($candidata) { $nombreImpresora = $candidata.Name }
    }
    if (-not $nombreImpresora) {
        linea "   [AVISO] no se pudo saber que impresora usar: configura EROIKA_PRINTER en el .env"
    } else {
        linea "   Impresora objetivo: $nombreImpresora"
        # Payload ESC/POS minimo: init + una linea + feed + corte
        $bytes = [byte[]](0x1b, 0x40) + [System.Text.Encoding]::ASCII.GetBytes("EROika diagnostico`r`n") + [byte[]](0x1d, 0x56, 0x00)
        $tmp = Join-Path $env:TEMP "eroika-diagnostico.bin"
        [System.IO.File]::WriteAllBytes($tmp, $bytes)
        $salida = & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $root "hub\imprimir.ps1") -Printer $nombreImpresora -DataFile $tmp 2>&1
        $codigo = $LASTEXITCODE
        Remove-Item $tmp -Force -ErrorAction SilentlyContinue
        if ($codigo -eq 0) {
            linea "   [OK] WritePrinter acepto los bytes: $salida"
        } else {
            linea "   [FALLA] WritePrinter devolvio codigo $codigo"
            linea "   Detalle: $salida"
            linea "   Revisa que la impresora no este en pausa y que el driver soporte trabajos RAW."
        }
    }
} else {
    linea "   [AVISO] falta imprimir.ps1 o EROika no esta instalado: se omite."
}
linea ""

# --------------------------------------------------------------------------
# 6. Prueba por el hub (opcional)
# --------------------------------------------------------------------------
if ($PruebaTicket -and $hubOk) {
    linea "6) TICKET DE PRUEBA POR EL HUB"
    try {
        $r = Invoke-WebRequest -Uri "http://127.0.0.1:$hubPort/api/printing/test" -UseBasicParsing -Method Post -TimeoutSec 30
        linea "   [OK] $($r.StatusCode): $($r.Content)"
    } catch {
        linea "   [FALLA] $($_.Exception.Message)"
        try { linea "   Detalle: $($_.ErrorDetails.Message)" } catch {}
    }
    linea ""
}

# --------------------------------------------------------------------------
# 7. Procesos y conectividad
# --------------------------------------------------------------------------
linea "7) PROCESOS"
$procesos = Get-Process node -ErrorAction SilentlyContinue | Select-Object Id, ProcessName, StartTime
if ($procesos) { $procesos | ForEach-Object { linea "   node PID $($_.Id) iniciado $($_.StartTime)" } }
else { linea "   (no hay procesos node.exe corriendo)" }
if ($root) {
    $pidFile = Join-Path $root "hub\data\hub.pid"
    if (Test-Path $pidFile) {
        $hubPid = (Get-Content $pidFile -Raw).Trim()
        $vivo = Get-Process -Id $hubPid -ErrorAction SilentlyContinue
        if ($vivo) { linea "   [OK] hub.pid = $hubPid (proceso vivo)" }
        else { linea "   [AVISO] hub.pid = $hubPid pero ese proceso ya no existe (hub detenido)" }
    } else {
        linea "   (sin hub.pid: el hub no esta corriendo)"
    }
    if (Test-Path (Join-Path $root "hub\data\hub.detenido")) {
        linea "   [AVISO] el hub quedo DETENIDO a mano (marcador hub.detenido): no volvera solo."
        linea "           Para levantarlo: acceso directo 'EROika' del Escritorio."
    }
}
try {
    $conn = Test-NetConnection -ComputerName 127.0.0.1 -Port $hubPort -WarningAction SilentlyContinue
    linea "   Puerto $hubPort abierto: $($conn.TcpTestSucceeded)"
} catch {}
linea ""
linea "=========================================================================="
linea "Fin del diagnostico"
linea "=========================================================================="

# Guardar el informe
$destino = Join-Path ([Environment]::GetFolderPath("Desktop")) "eroika-diagnostico-impresion.txt"
try {
    $reporte -join [Environment]::NewLine | Out-File -FilePath $destino -Encoding UTF8
    Write-Host ""
    Write-Host "Informe guardado en: $destino" -ForegroundColor Green
} catch {
    Write-Host "No se pudo guardar el informe en el Escritorio." -ForegroundColor Yellow
}
