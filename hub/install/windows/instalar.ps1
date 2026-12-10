# EROika - Instalador para Windows 10/11
#
# Uso:
#   powershell -ExecutionPolicy Bypass -File instalar.ps1
#   powershell -ExecutionPolicy Bypass -File instalar.ps1 -Printer "Xprinter XP-80 (POS-80C)"
#   powershell -ExecutionPolicy Bypass -File instalar.ps1 -Desinstalar
#
# - No guarda secretos: solo la clave publica de Supabase.
# - No necesita permisos de administrador: instala por usuario y usa la carpeta
#   de inicio de Windows para el arranque automatico.
# - Resuelve Node solo (del sistema, portable incluido o descargado de nodejs.org).

param(
    [string]$Printer = "",
    [string]$InstallDir = "",
    [switch]$Desinstalar,
    [switch]$SinVerificacion
)

$ErrorActionPreference = "Stop"
$minNodeMajor = 18
$minNodeMinor = 17
$nodeVersion = "22.21.1"
$hubPort = 8787

Write-Host ""
Write-Host "==> EROika - Instalacion para Windows" -ForegroundColor Cyan
Write-Host ""

# ===========================================================================
# Utilidades
# ===========================================================================
function Test-Windows10OrNewer {
    $version = [System.Environment]::OSVersion.Version
    return ($version.Major -gt 10) -or ($version.Major -eq 10 -and $version.Build -ge 10240)
}

function Get-InstallRoot {
    if ($InstallDir -ne "") { return $InstallDir }
    $default = "C:\EROika"
    try {
        $probe = Join-Path $Default ".permiso-$([guid]::NewGuid().ToString('N'))"
        New-Item -ItemType Directory -Path $probe -ErrorAction Stop | Out-Null
        Remove-Item -Path $probe -Recurse -Force
        return $default
    } catch {
        return Join-Path $env:LOCALAPPDATA "EROika"
    }
}

function Get-SourceRoot {
    $root = $PSScriptRoot
    if (-not (Test-Path "$root\src")) {
        $root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
    }
    return $root
}

function Test-VirtualPrinter($entry) {
    $name = [string]$entry.Name
    $port = [string]$entry.PortName
    if ($port -match '^(PORTPROMPT:|FILE:)') { return $true }
    return $name -match '(?i)(print to pdf|xps document writer|onenote|print to onenote|adobe pdf|^fax$)'
}

function Get-InstalledPrinters {
    try {
        $json = Get-Printer | Select-Object Name, DriverName, PortName | ConvertTo-Json -Compress
        if (-not $json) { return @() }
        $parsed = $json | ConvertFrom-Json
        if ($parsed -is [array]) { return @($parsed) }
        return @($parsed)
    } catch {
        Write-Host "AVISO: no se pudieron listar las impresoras de Windows." -ForegroundColor Yellow
        return @()
    }
}

# ===========================================================================
# Node.js: del sistema -> portable incluido -> descarga automatica
# ===========================================================================
function Get-SystemNode {
    $node = Get-Command node -ErrorAction SilentlyContinue
    if (-not $node) { return $null }
    $raw = node -v 2>$null
    $numbers = @([regex]::Matches([string]$raw, '\d+') | ForEach-Object { [int]$_.Value })
    if ($numbers.Count -lt 2) { return $null }
    $ok = ($numbers[0] -gt $minNodeMajor) -or ($numbers[0] -eq $minNodeMajor -and $numbers[1] -ge $minNodeMinor)
    if (-not $ok) { return $null }
    # Se devuelve la ruta absoluta: el autoinicio y la tarea programada no
    # heredan el PATH de esta consola, y "node" sin ruta no arranca en ese caso.
    return @{ Version = $raw.Trim(); Path = [string]$node.Source }
}

function Get-BundledNode {
    $candidate = Join-Path $PSScriptRoot "node\node.exe"
    if (Test-Path $candidate) { return $candidate }
    return $null
}

function Install-PortableNode($targetDir) {
    $zipUrl = "https://nodejs.org/dist/v$nodeVersion/node-v$nodeVersion-win-x64.zip"
    $zipPath = Join-Path $env:TEMP "eroika-node-$nodeVersion.zip"
    Write-Host "Descargando Node.js $nodeVersion (una sola vez)..." -ForegroundColor Cyan
    Write-Host "  $zipUrl"
    $downloader = Get-Command curl.exe -ErrorAction SilentlyContinue
    if ($downloader) {
        & curl.exe -fL --retry 3 -o $zipPath $zipUrl
        if ($LASTEXITCODE -ne 0) { throw "No se pudo descargar Node.js desde nodejs.org." }
    } else {
        $web = New-Object System.Net.WebClient
        $web.DownloadFile($zipUrl, $zipPath)
    }
    $extract = Join-Path $env:TEMP "eroika-node-$nodeVersion"
    if (Test-Path $extract) { Remove-Item $extract -Recurse -Force }
    Expand-Archive -Path $zipPath -DestinationPath $extract -Force
    $found = Get-ChildItem -Path $extract -Recurse -Filter "node.exe" | Select-Object -First 1
    if (-not $found) { throw "El paquete de Node no contiene node.exe." }
    New-Item -ItemType Directory -Force -Path $targetDir | Out-Null
    Copy-Item $found.FullName -Destination (Join-Path $targetDir "node.exe") -Force
    Remove-Item $extract -Recurse -Force
    Remove-Item $zipPath -Force -ErrorAction SilentlyContinue
    Write-Host "Node.js portable instalado en $targetDir" -ForegroundColor Green
    return (Join-Path $targetDir "node.exe")
}

function Resolve-Node($root) {
    $systemNode = Get-SystemNode
    if ($systemNode) {
        Write-Host "Node.js del sistema: $($systemNode.Version)" -ForegroundColor Green
        return @{ Command = $systemNode.Path; Portable = $false }
    }
    $bundled = Get-BundledNode
    if ($bundled) {
        $target = Join-Path $root "node"
        if (-not (Test-Path (Join-Path $target "node.exe"))) {
            New-Item -ItemType Directory -Force -Path $target | Out-Null
            Copy-Item $bundled -Destination (Join-Path $target "node.exe") -Force
        }
        Write-Host "Node.js portable (incluido en el paquete)" -ForegroundColor Green
        return @{ Command = (Join-Path $target "node.exe"); Portable = $true }
    }
    $target = Join-Path $root "node"
    $portable = Install-PortableNode $target
    return @{ Command = $portable; Portable = $true }
}

# ===========================================================================
# Desinstalacion
# ===========================================================================
function Uninstall-EROika {
    $roots = @("C:\EROika", (Join-Path $env:LOCALAPPDATA "EROika"))
    $desktop = [Environment]::GetFolderPath("Desktop")
    $startup = [Environment]::GetFolderPath("Startup")
    foreach ($link in @((Join-Path $desktop "EROika.lnk"), (Join-Path $startup "EROika.lnk"))) {
        if (Test-Path $link) {
            Remove-Item $link -Force
            Write-Host "Acceso directo eliminado: $link"
        }
    }
    foreach ($tarea in @("EROika Impresion", "EROika Impresion - Vigilancia")) {
        try {
            Unregister-ScheduledTask -TaskName $tarea -Confirm:$false -ErrorAction SilentlyContinue
            schtasks /Delete /TN $tarea /F 2>$null | Out-Null
            Write-Host "Tarea programada eliminada: $tarea"
        } catch {}
    }
    try {
        Remove-Item -Path "HKCU:\Software\Classes\eroika" -Recurse -Force -ErrorAction SilentlyContinue
        Write-Host "Protocolo eroika:// eliminado"
    } catch {}
    foreach ($root in $roots) {
        if (Test-Path $root) {
            Write-Host "Eliminando $root ..."
            Remove-Item $root -Recurse -Force
        }
    }
    Write-Host ""
    Write-Host "==> EROika desinstalado." -ForegroundColor Green
    Write-Host "Si el hub seguia abierto, cerralo desde su ventana o con el Administrador de tareas."
}

if ($Desinstalar) {
    Uninstall-EROika
    exit 0
}

# ===========================================================================
# 1. Requisitos
# ===========================================================================
if (-not (Test-Windows10OrNewer)) {
    Write-Host "ERROR: se necesita Windows 10 o superior." -ForegroundColor Red
    exit 1
}
Write-Host "Windows detectado: $([System.Environment]::OSVersion.VersionString)" -ForegroundColor Green

# ===========================================================================
# 2. Destino de instalacion (sin permisos de administrador)
# ===========================================================================
$root = Get-InstallRoot
$hubRoot = Join-Path $root "hub"
New-Item -ItemType Directory -Force -Path $hubRoot | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $root "caja") | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $root "stock") | Out-Null
Write-Host "Instalando en: $root" -ForegroundColor Green

# ===========================================================================
# 3. Node.js
# ===========================================================================
$nodeInfo = Resolve-Node $root

# ===========================================================================
# 4. Archivos del hub y de las apps
# ===========================================================================
$sourceRoot = Get-SourceRoot
if (-not (Test-Path "$sourceRoot\src")) {
    Write-Host "ERROR: no se encontro la carpeta src\ junto al instalador." -ForegroundColor Red
    exit 1
}

# Copia limpia: si hub\src ya existe, hay que BORRARLO antes. Copy-Item -Recurse
# sobre un destino existente anida la carpeta (hub\src\src) y deja corriendo el
# codigo viejo: por eso una actualizacion nunca se aplicaba y habia que
# reinstalar desde cero. Se detecta y se repara esa instalacion heredada.
$hubSrc = Join-Path $hubRoot "src"
if (Test-Path (Join-Path $hubSrc "src")) {
    Write-Host "AVISO: se encontro una instalacion anterior con codigo anidado (src\src)." -ForegroundColor Yellow
    Write-Host "       Se repara ahora: el codigo nuevo reemplaza al viejo." -ForegroundColor Yellow
}
if (Test-Path $hubSrc) {
    Remove-Item -Path $hubSrc -Recurse -Force -ErrorAction Stop
}
Copy-Item -Path "$sourceRoot\src\*" -Destination $hubSrc -Recurse -Force
Copy-Item -Path "$sourceRoot\package.json" -Destination (Join-Path $hubRoot "package.json") -Force

# Version instalada: permite saber de un vistazo si la PC quedo actualizada.
$versionInstalada = "desconocida"
try {
    $manifest = Get-Content (Join-Path $sourceRoot "package.json") -Raw | ConvertFrom-Json
    $versionInstalada = [string]$manifest.version
} catch {}
Set-Content -Path (Join-Path $hubRoot "VERSION.txt") -Value $versionInstalada -Encoding ASCII
Write-Host "Hub instalado (version $versionInstalada)"

$imprimirSource = Join-Path $PSScriptRoot "imprimir.ps1"
if (-not (Test-Path $imprimirSource)) { $imprimirSource = Join-Path $hubRoot "imprimir.ps1" }
if (-not (Test-Path $imprimirSource)) {
    Write-Host "ERROR: no se encontro imprimir.ps1 (WritePrinter)." -ForegroundColor Red
    exit 1
}
Copy-Item -Path $imprimirSource -Destination (Join-Path $hubRoot "imprimir.ps1") -Force
Write-Host "Hub y script de impresion copiados"

$diagnosticoSource = Join-Path $PSScriptRoot "diagnostico.ps1"
if (Test-Path $diagnosticoSource) {
    Copy-Item -Path $diagnosticoSource -Destination (Join-Path $root "diagnostico.ps1") -Force
    Write-Host "Diagnostico de impresion copiado a $root\diagnostico.ps1"
}

foreach ($app in @("caja", "stock")) {
    $origin = Join-Path $PSScriptRoot $app
    if (-not (Test-Path (Join-Path $origin "index.html"))) {
        $origin = Join-Path $sourceRoot $app
    }
    if (Test-Path (Join-Path $origin "index.html")) {
        $destino = Join-Path $root $app
        if (Test-Path $destino) { Remove-Item -Path "$destino\*" -Recurse -Force -ErrorAction SilentlyContinue }
        Copy-Item -Path "$origin\*" -Destination $destino -Recurse -Force
        Write-Host "App $app copiada"
    } else {
        Write-Host "AVISO: no se encontro la app $app compilada." -ForegroundColor Yellow
    }
}

# Se guarda el paquete de instalacion en la PC: permite actualizar o
# desinstalar sin volver a descargarlo y sin depender de la carpeta temporal
# de Windows (donde se extrajo el zip).
$paquete = Join-Path $root "instalador"
New-Item -ItemType Directory -Force -Path $paquete | Out-Null
foreach ($item in @("INSTALAR.bat", "INSTALAR-IMPRESORA.bat", "instalar.ps1", "instalar-impresora.ps1", "imprimir.ps1", "diagnostico.ps1", "package.json", "src", "caja", "stock")) {
    foreach ($origen in @((Join-Path $PSScriptRoot $item), (Join-Path $sourceRoot $item))) {
        if (-not $origen -or -not (Test-Path $origen)) { continue }
        $destino = Join-Path $paquete $item
        if ((Get-Item $origen).PSIsContainer) {
            if (Test-Path $destino) { Remove-Item $destino -Recurse -Force -ErrorAction SilentlyContinue }
            New-Item -ItemType Directory -Force -Path $destino | Out-Null
            Copy-Item -Path "$origen\*" -Destination $destino -Recurse -Force
        } else {
            Copy-Item -Path $origen -Destination $destino -Force
        }
        break
    }
}
Write-Host "Paquete de instalacion guardado en $paquete"

# ===========================================================================
# 5. Impresora
# ===========================================================================
$printers = Get-InstalledPrinters
$physical = @($printers | Where-Object { -not (Test-VirtualPrinter $_) })
$selected = $null

if ($Printer -ne "") {
    $selected = $printers | Where-Object { $_.Name -ieq $Printer } | Select-Object -First 1
    if (-not $selected) {
        Write-Host "ERROR: la impresora '$Printer' no esta instalada en Windows." -ForegroundColor Red
        Write-Host "Impresoras instaladas:"
        foreach ($p in $printers) { Write-Host "  - $($p.Name)" }
        exit 1
    }
} elseif ($physical.Count -eq 1) {
    $selected = $physical[0]
} elseif ($physical.Count -gt 1) {
    $matched = @($physical | Where-Object { $_.Name -match '(?i)(xprinter|xp[-_ ]?\d{2,4}|pos[-_ ]?\d{2,4})' })
    if ($matched.Count -ge 1) {
        $selected = $matched[0]
    } else {
        Write-Host "Se encontraron varias impresoras. Elegi la POS:" -ForegroundColor Yellow
        for ($i = 0; $i -lt $physical.Count; $i++) {
            Write-Host ("  [{0}] {1}" -f ($i + 1), $physical[$i].Name)
        }
        $answer = Read-Host "Numero de impresora (Enter = saltear)"
        if ($answer -match '^\d+$' -and [int]$answer -ge 1 -and [int]$answer -le $physical.Count) {
            $selected = $physical[[int]$answer - 1]
        }
    }
} else {
    Write-Host "AVISO: no hay impresoras POS instaladas en Windows." -ForegroundColor Yellow
    Write-Host "La impresora puede estar enchufada y que Windows no la haya instalado."
    # Reparacion automatica: busca el USB de la impresora y la instala con el
    # driver generico de Windows (sin descargar nada del fabricante).
    $reparador = Join-Path $PSScriptRoot "instalar-impresora.ps1"
    if (-not (Test-Path $reparador)) { $reparador = Join-Path $root "instalador\instalar-impresora.ps1" }
    if (Test-Path $reparador) {
        Write-Host "Intentando instalar la impresora automaticamente..." -ForegroundColor Cyan
        & powershell -NoProfile -ExecutionPolicy Bypass -File $reparador
        $printers = Get-InstalledPrinters
        $physical = @($printers | Where-Object { -not (Test-VirtualPrinter $_) })
        if ($physical.Count -ge 1) {
            $selected = $physical[0]
        }
    } else {
        Write-Host "Conecta la impresora por USB y vuelve a ejecutar este script."
    }
    Write-Host "Tambien podes indicarla con:  -Printer `"Xprinter XP-80 (POS-80C)`""
}

$printerName = "Xprinter XP-80 (POS-80C)"
if ($selected) {
    $printerName = [string]$selected.Name
    Write-Host "Impresora seleccionada: $printerName" -ForegroundColor Green
}

# ===========================================================================
# 6. Configuracion (.env) - sin secretos, sin pisar lo ya configurado
# ===========================================================================
$envPath = Join-Path $hubRoot ".env"
$values = @{}
if (Test-Path $envPath) {
    foreach ($line in Get-Content $envPath) {
        $t = $line.Trim()
        if (-not $t -or $t.StartsWith('#')) { continue }
        $i = $t.IndexOf('=')
        if ($i -le 0) { continue }
        $values[$t.Substring(0, $i).Trim()] = $t.Substring($i + 1).Trim()
    }
}
if (-not $values.ContainsKey('SUPABASE_URL')) { $values['SUPABASE_URL'] = 'https://sqcjkikvmfvowziqseqk.supabase.co' }
if (-not $values.ContainsKey('SUPABASE_ANON_KEY')) { $values['SUPABASE_ANON_KEY'] = 'sb_publishable_lkD5S1ETtAC7nwOopgt66Q_2Bui6Wox' }
$values['EROIKA_APP_DIR'] = (Join-Path $root "caja")
$values['EROIKA_STOCK_DIR'] = (Join-Path $root "stock")
$values['EROIKA_PRINTER'] = $printerName
$values['EROIKA_PRINTER_TRANSPORT'] = 'local'
$values['EROIKA_PRINTER_SETTLE_MS'] = '400'
$values['EROIKA_PRINTER_RECONNECT_MS'] = '5000'

$ordered = @('SUPABASE_URL','SUPABASE_ANON_KEY','EROIKA_APP_DIR','EROIKA_STOCK_DIR','EROIKA_PRINTER','EROIKA_PRINTER_TRANSPORT','EROIKA_PRINTER_SETTLE_MS','EROIKA_PRINTER_RECONNECT_MS')
$lines = @('# EROika - configuracion de esta PC (sin secretos)')
foreach ($key in $ordered) { $lines += "$key=$($values[$key])" }
foreach ($key in @($values.Keys | Sort-Object)) {
    if ($ordered -notcontains $key) { $lines += "$key=$($values[$key])" }
}
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllLines($envPath, [string[]]$lines, $utf8NoBom)
Write-Host "Configuracion escrita en $envPath"

# ===========================================================================
# 7. Inicio automatico y accesos directos
# ===========================================================================
# Ruta absoluta de node: el autoinicio y la tarea programada no heredan el PATH.
$nodeCmd = "`"$($nodeInfo.Command)`" `"src\server.js`""

# Consola visible: solo para soporte o para mirar el log en vivo.
$starter = "@echo off`r`ntitle EROika Hub`r`ncd /d $hubRoot`r`n$nodeCmd`r`npause"
Set-Content -Path (Join-Path $root "iniciar-eroika.bat") -Value $starter -Encoding ASCII

# Lanzador sin ventana: el hub corre en segundo plano como cualquier servicio.
# Uso:
#   iniciar-eroika.vbs                -> inicia el hub
#   iniciar-eroika.vbs vigilar        -> modo vigilante (no lo revive si el
#                                       usuario lo detuvo a mano)
#   iniciar-eroika.vbs eroika://...   -> si el enlace dice "restart", reinicia
$vbs = "' EROika - inicia el hub de impresion en segundo plano (sin ventana)`r`n"
$vbs += "' Uso: iniciar-eroika.vbs [vigilar | eroika://restart]`r`n"
$vbs += "Option Explicit`r`n"
$vbs += "Dim shell, fso, raiz, marcador, pidFile, vigilancia, reiniciar, arg`r`n"
$vbs += "Set shell = CreateObject(`"WScript.Shell`")`r`n"
$vbs += "Set fso = CreateObject(`"Scripting.FileSystemObject`")`r`n"
$vbs += "raiz = `"$hubRoot`"`r`n"
$vbs += "marcador = raiz & `"\data\hub.detenido`"`r`n"
$vbs += "pidFile = raiz & `"\data\hub.pid`"`r`n"
$vbs += "vigilancia = False`r`n"
$vbs += "reiniciar = False`r`n"
$vbs += "If WScript.Arguments.Count > 0 Then`r`n"
$vbs += "    arg = LCase(WScript.Arguments(0))`r`n"
$vbs += "    If arg = `"vigilar`" Then vigilancia = True`r`n"
$vbs += "    If InStr(1, arg, `"restart`") > 0 Then reiniciar = True`r`n"
$vbs += "End If`r`n"
$vbs += "If vigilancia Then`r`n"
$vbs += "    If fso.FileExists(marcador) Then WScript.Quit 0`r`n"
$vbs += "Else`r`n"
$vbs += "    If fso.FileExists(marcador) Then fso.DeleteFile marcador, True`r`n"
$vbs += "End If`r`n"
$vbs += "If reiniciar Then`r`n"
$vbs += "    Dim ts, pid`r`n"
$vbs += "    pid = `"`"`r`n"
$vbs += "    If fso.FileExists(pidFile) Then`r`n"
$vbs += "        Set ts = fso.OpenTextFile(pidFile, 1)`r`n"
$vbs += "        If Not ts.AtEndOfStream Then pid = Trim(ts.ReadLine)`r`n"
$vbs += "        ts.Close`r`n"
$vbs += "    End If`r`n"
$vbs += "    If pid <> `"`" Then shell.Run `"taskkill /PID `" & pid & `" /F`", 0, True`r`n"
$vbs += "    WScript.Sleep 1000`r`n"
$vbs += "End If`r`n"
$vbs += "shell.CurrentDirectory = raiz`r`n"
$vbs += "shell.Run `"" + $nodeCmd.Replace('"', '""') + "`", 0, False`r`n"
Set-Content -Path (Join-Path $root "iniciar-eroika.vbs") -Value $vbs -Encoding ASCII

# Detener el hub: necesario para actualizar o desinstalar.
$detener = "@echo off`r`ntitle EROika - Detener el hub`r`n"
$detener += "set `"PIDFILE=$hubRoot\data\hub.pid`"`r`n"
$detener += "set `"MARCADOR=$hubRoot\data\hub.detenido`"`r`n"
$detener += "echo. > `"%MARCADOR%`"`r`n"
$detener += "if not exist `"%PIDFILE%`" (`r`n  echo El hub de EROika ya estaba detenido.`r`n  pause`r`n  exit /b 0`r`n)`r`n"
$detener += "set /p HUBPID=<`"%PIDFILE%`"`r`n"
$detener += "taskkill /PID %HUBPID% /F >nul 2>&1`r`n"
$detener += "del `"%PIDFILE%`" >nul 2>&1`r`n"
$detener += "echo Hub de impresion detenido (no vuelve a arrancar solo hasta iniciarlo de nuevo).`r`npause`r`n"
Set-Content -Path (Join-Path $root "detener-eroika.bat") -Value $detener -Encoding ASCII

$WshShell = New-Object -ComObject WScript.Shell
$desktop = [Environment]::GetFolderPath("Desktop")
$shortcut = $WshShell.CreateShortcut((Join-Path $desktop "EROika.lnk"))
$shortcut.TargetPath = (Join-Path $root "iniciar-eroika.vbs")
$shortcut.WorkingDirectory = $hubRoot
$shortcut.Description = "EROika - Servicio de impresion (en segundo plano)"
$shortcut.Save()

# Arranque automatico con Windows. Primero una tarea programada (arranca al
# iniciar la sesion Y revisa cada 5 minutos que el hub siga vivo: si murio, lo
# levanta sola). Si Windows no permite crearla, se usa la carpeta de inicio.
$vbsPath = Join-Path $root "iniciar-eroika.vbs"
$taskName = "EROika Impresion"
$taskWatch = "EROika Impresion - Vigilancia"
$mecanismo = ""
try {
    $ajustes = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
        -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -StartWhenAvailable
    $principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited

    $accionInicio = New-ScheduledTaskAction -Execute "wscript.exe" -Argument "`"$vbsPath`"" -WorkingDirectory $hubRoot
    Register-ScheduledTask -TaskName $taskName -Action $accionInicio `
        -Trigger (New-ScheduledTaskTrigger -AtLogOn -User "$env:USERNAME") `
        -Principal $principal -Settings $ajustes -Force | Out-Null

    $accionVigilancia = New-ScheduledTaskAction -Execute "wscript.exe" -Argument "`"$vbsPath`" vigilar" -WorkingDirectory $hubRoot
    Register-ScheduledTask -TaskName $taskWatch -Action $accionVigilancia `
        -Trigger (New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5)) `
        -Principal $principal -Settings $ajustes -Force | Out-Null

    $mecanismo = "tarea programada"
} catch {
    # Windows puede negar la tarea programada al usuario: se intenta con schtasks.
    $mecanismo = ""
    schtasks /Create /TN "$taskName" /TR "wscript.exe `"$vbsPath`"" /SC ONLOGON /RL LIMITED /F | Out-Null
    if ($LASTEXITCODE -eq 0) {
        schtasks /Create /TN "$taskWatch" /TR "wscript.exe `"$vbsPath`" vigilar" /SC MINUTE /MO 5 /RL LIMITED /F | Out-Null
        if ($LASTEXITCODE -eq 0) { $mecanismo = "tarea programada (schtasks)" }
    }
}

if ($mecanismo -ne "") {
    # Con la tarea no hace falta el acceso directo de inicio: arranca uno solo.
    $startup = [Environment]::GetFolderPath("Startup")
    $legacy = Join-Path $startup "EROika.lnk"
    if (Test-Path $legacy) { Remove-Item $legacy -Force }
    Write-Host "Arranque automatico: $mecanismo (sin ventana, con vigilancia cada 5 minutos)" -ForegroundColor Green
} else {
    $startup = [Environment]::GetFolderPath("Startup")
    $startupShortcut = $WshShell.CreateShortcut((Join-Path $startup "EROika.lnk"))
    $startupShortcut.TargetPath = $vbsPath
    $startupShortcut.WorkingDirectory = $hubRoot
    $startupShortcut.Save()
    Write-Host "Arranque automatico: carpeta de inicio de Windows (sin vigilancia)" -ForegroundColor Yellow
}

# Protocolo eroika://start (solo por usuario, sin permisos de administrador).
# Permite que la app levante el hub instalado sin volver a descargar nada.
# IMPORTANTE: pendiente de verificacion en Windows 11 - no se da por garantizado.
try {
    $clase = "HKCU:\Software\Classes\eroika"
    New-Item -Path $clase -Force | Out-Null
    Set-ItemProperty -Path $clase -Name "(default)" -Value "URL:EROika Protocol"
    Set-ItemProperty -Path $clase -Name "URL Protocol" -Value ""
    New-Item -Path "$clase\shell\open\command" -Force | Out-Null
    Set-ItemProperty -Path "$clase\shell\open\command" -Name "(default)" -Value "`"$root\iniciar-eroika.vbs`""
    Write-Host "Protocolo eroika:// registrado (pendiente de verificacion manual)"
} catch {
    Write-Host "AVISO: no se pudo registrar el protocolo eroika:// ($($_.Exception.Message))" -ForegroundColor Yellow
}

# ===========================================================================
# 8. Verificacion final
# ===========================================================================
if ($SinVerificacion) {
    Write-Host ""
    Write-Host "==> EROika instalado (sin verificacion)." -ForegroundColor Green
    exit 0
}

Write-Host ""
Write-Host "==> Verificacion final" -ForegroundColor Cyan

$healthUrl = "http://127.0.0.1:$hubPort/api/health"
$statusUrl = "http://127.0.0.1:$hubPort/api/printing/status"
$testUrl = "http://127.0.0.1:$hubPort/api/printing/test"

$running = $false
try {
    $probe = Invoke-WebRequest -Uri $healthUrl -UseBasicParsing -TimeoutSec 3
    if ($probe.StatusCode -eq 200) { $running = $true }
} catch { $running = $false }

if (-not $running) {
    Write-Host "Iniciando el hub local en segundo plano..." -ForegroundColor Cyan
    Start-Process (Join-Path $root "iniciar-eroika.vbs") | Out-Null
    $deadline = (Get-Date).AddSeconds(20)
    while ((Get-Date) -lt $deadline -and -not $running) {
        Start-Sleep -Milliseconds 500
        try {
            $probe = Invoke-WebRequest -Uri $healthUrl -UseBasicParsing -TimeoutSec 3
            if ($probe.StatusCode -eq 200) { $running = $true }
        } catch { $running = $false }
    }
}

if ($running) {
    Write-Host "[OK] Hub local respondiendo en http://127.0.0.1:$hubPort" -ForegroundColor Green
    try {
        $status = Invoke-WebRequest -Uri $statusUrl -UseBasicParsing -TimeoutSec 6
        $json = $status.Content | ConvertFrom-Json
        $device = [string]$json.device
        $transport = [string]$json.transport
        $available = [bool]$json.available
        Write-Host "[OK] Impresora: $device" -ForegroundColor Green
        Write-Host "     Transporte: $transport"
        if ($available) {
            Write-Host "[OK] Impresora disponible para imprimir." -ForegroundColor Green
        } else {
            Write-Host "[AVISO] La impresora todavia no esta disponible: $($json.message)" -ForegroundColor Yellow
        }
    } catch {
        Write-Host "[AVISO] No se pudo consultar el estado de la impresora." -ForegroundColor Yellow
    }

    Write-Host ""
    $answer = Read-Host "Queres imprimir un ticket de prueba ahora? (s/n)"
    if ($answer -match '^(s|si|y|yes)$') {
        try {
            $result = Invoke-WebRequest -Uri $testUrl -UseBasicParsing -Method Post -TimeoutSec 20
            Write-Host "[OK] Ticket de prueba enviado a la impresora." -ForegroundColor Green
        } catch {
            $detail = ""
            try { $detail = $_.ErrorDetails.Message } catch {}
            Write-Host "[AVISO] No se pudo imprimir el ticket de prueba. $detail" -ForegroundColor Yellow
        }
    }
} else {
    Write-Host "[AVISO] El hub no respondio en $healthUrl." -ForegroundColor Yellow
    Write-Host "Abrilo con el acceso directo de EROika y volve a probar."
}

# ===========================================================================
# 9. Resumen
# ===========================================================================
Write-Host ""
Write-Host "==> EROika instalado (version $versionInstalada)." -ForegroundColor Green
Write-Host @"
  El hub de impresion corre EN SEGUNDO PLANO: no hay ventana abierta y
  arranca solo con Windows. Es el quien habla con la impresora: si se detiene,
  la caja sigue funcionando pero no imprime.

  Caja (POS):  https://caja-registradora-gestora.vercel.app/
  Estado interno de esta PC (solo para soporte, no hay que configurarlo): 
               http://127.0.0.1:$hubPort/
  Estado:      $statusUrl

  Instalado en: $root
  Version:      $versionInstalada
  Impresora:    $printerName
  Node:         $(if ($nodeInfo.Portable) { 'portable (incluido)' } else { $nodeInfo.Command })
  Arranque:     $(if ($mecanismo -ne "") { "$mecanismo (vuelve solo si se detiene)" } else { "carpeta de inicio de Windows" })

  Detener el hub:   $root\detener-eroika.bat
  Ver el registro:  type "$hubRoot\data\hub.log"
  Consola (soporte): $root\iniciar-eroika.bat

  Si la impresora NO aparece en Windows (pero hace ruido al enchufarla):
    powershell -ExecutionPolicy Bypass -File "$root\instalador\instalar-impresora.ps1" -PruebaTicket

  Para actualizar: baja el paquete nuevo y ejecuta su INSTALAR.bat
  (actualiza encima, no borra nada).
  Para desinstalar: powershell -ExecutionPolicy Bypass -File "$root\instalador\instalar.ps1" -Desinstalar
"@
