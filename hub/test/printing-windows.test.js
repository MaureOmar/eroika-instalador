'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const SCRIPT_PATH = path.join(__dirname, '..', 'install', 'windows', 'imprimir.ps1')

test('el script de impresión Windows existe en install/windows/imprimir.ps1', () => {
  assert.ok(fs.existsSync(SCRIPT_PATH), `No se encontró: ${SCRIPT_PATH}`)
})

test('el script usa WritePrinter via winspool.drv (API oficial de Windows)', () => {
  const content = fs.readFileSync(SCRIPT_PATH, 'utf8')
  assert.ok(content.includes('winspool.drv'), 'Debe usar winspool.drv')
  assert.ok(content.includes('WritePrinter'), 'Debe llamar WritePrinter')
  assert.ok(content.includes('OpenPrinter'), 'Debe llamar OpenPrinter')
  assert.ok(content.includes('StartDocPrinter'), 'Debe llamar StartDocPrinter')
  assert.ok(content.includes('RAW'), 'Debe usar tipo RAW para ESC/POS')
})

test('el script acepta -Printer y -DataFile como parámetros', () => {
  const content = fs.readFileSync(SCRIPT_PATH, 'utf8')
  assert.ok(content.includes('param('), 'Debe declarar parámetros')
  assert.ok(content.includes('$Printer'), 'Debe aceptar el nombre de la impresora')
  assert.ok(content.includes('$DataFile'), 'Debe aceptar la ruta del archivo de datos')
})

test('el script lee bytes del archivo y los imprime', () => {
  const content = fs.readFileSync(SCRIPT_PATH, 'utf8')
  assert.ok(content.includes('ReadAllBytes'), 'Debe leer el archivo como bytes')
  assert.ok(content.includes('PrintRaw'), 'Debe llamar PrintRaw')
})

test('el script devuelve exit 0 en éxito y exit 1 en error', () => {
  const content = fs.readFileSync(SCRIPT_PATH, 'utf8')
  assert.ok(content.includes('exit 0'), 'Debe exit 0 en éxito')
  assert.ok(content.includes('exit 1'), 'Debe exit 1 en error')
})

test('el instalador de Windows copia el script de impresión', () => {
  const installer = path.join(__dirname, '..', 'install', 'windows', 'instalar.ps1')
  assert.ok(fs.existsSync(installer), `No se encontró: ${installer}`)
  const content = fs.readFileSync(installer, 'utf8')
  assert.ok(content.includes('imprimir.ps1'), 'El instalador debe copiar imprimir.ps1')
})

test('el hub exporta las funciones de impresión necesarias', () => {
  const printing = require('../src/printing')
  assert.ok(typeof printing.writeToDevice === 'function', 'writeToDevice debe ser una función')
  assert.ok(typeof printing.createPrintingService === 'function', 'createPrintingService debe ser una función')
  assert.ok(typeof printing.detectUsbDevice === 'function', 'detectUsbDevice debe ser una función')
})

test('el .env del hub no contiene service_role ni claves secretas', () => {
  const envPath = path.join(__dirname, '..', '.env')
  if (!fs.existsSync(envPath)) return
  const content = fs.readFileSync(envPath, 'utf8')
  assert.ok(!content.includes('sb_secret_'), 'No debe contener sb_secret_')
  assert.ok(!content.includes('service_role='), 'No debe contener service_role=')
  assert.ok(content.includes('SUPABASE_ANON_KEY='), 'Debe contener SUPABASE_ANON_KEY')
  assert.ok(content.includes('sb_publishable_'), 'La clave debe ser publishable')
})

// ── Selección de impresora en Windows ────────────────────────────────────────

const { createPrintingService, detectUsbDevice, resolveLocalDevice } = require('../src/printing')

const WINDOWS_PRINTERS = [
  { Name: 'Microsoft Print to PDF', DriverName: 'Microsoft Print To PDF', PortName: 'PORTPROMPT:', PrinterStatus: 'Normal' },
  { Name: 'Microsoft XPS Document Writer', DriverName: 'Microsoft XPS Document Writer', PortName: 'PORTPROMPT:', PrinterStatus: 'Normal' },
  { Name: 'Fax', DriverName: 'Microsoft Shared Fax Driver', PortName: 'PORTPROMPT:', PrinterStatus: 'Normal' },
  { Name: 'OneNote', DriverName: 'OneNote for Windows 10', PortName: 'PORTPROMPT:', PrinterStatus: 'Normal' },
  { Name: 'Xprinter XP-80 (POS-80C)', DriverName: 'Xprinter XP-80', PortName: 'USB001', PrinterStatus: 'Normal' }
]

const PNP_DEVICE = { Name: 'Xprinter XP-80 (POS-80C)', DeviceID: 'USB\\VID_0483&PID_5743&MI_00' }

/** PowerShell simulado: devuelve las impresoras y el dispositivo PnP dados. */
function fakePowerShell({ printers = WINDOWS_PRINTERS, pnp = [PNP_DEVICE], exists = true } = {}) {
  return (args) => {
    const script = args.join(' ')
    if (script.includes('Get-Printer | Select')) return JSON.stringify(printers)
    if (script.includes('Win32_PnPEntity')) return JSON.stringify(pnp)
    if (script.includes('Get-Printer -Name')) return exists ? 'True' : 'False'
    return ''
  }
}

const WIN = (overrides = {}) => ({ platform: 'win32', runPowerShell: fakePowerShell(), ...overrides })

test('Windows: el nombre de la impresora acepta espacios y paréntesis', () => {
  for (const nombre of ['Xprinter XP-80', 'Xprinter XP-80 (POS-80C)', 'Generic / Text Only']) {
    assert.doesNotThrow(
      () => createPrintingService({ printerName: nombre, store: { getState: () => ({ sales: [] }) } }),
      `debe aceptar el nombre ${JSON.stringify(nombre)}`
    )
  }
})

test('Windows: el nombre de la impresora sigue rechazando caracteres inválidos', () => {
  for (const nombre of ['   ', 'x'.repeat(65), 'impre<sora', 'impre|sora', 'impresora?"']) {
    assert.throws(
      () => createPrintingService({ printerName: nombre, store: { getState: () => ({ sales: [] }) } }),
      /no es válido/,
      `debe rechazar el nombre ${JSON.stringify(nombre)}`
    )
  }
})

test('Windows: elige la impresora POS aunque Windows traiga las suyas antes', () => {
  const device = resolveLocalDevice(WIN())
  assert.equal(device.path, 'Xprinter XP-80 (POS-80C)', 'debe elegir la POS, no la primera de la lista')
})

test('Windows: el nombre configurado (EROIKA_PRINTER) tiene prioridad', () => {
  const printers = [
    { Name: 'Otra impresora fisica', DriverName: 'Otra', PortName: 'USB002', PrinterStatus: 'Normal' },
    { Name: 'Xprinter XP-80 (POS-80C)', DriverName: 'Xprinter XP-80', PortName: 'USB001', PrinterStatus: 'Normal' }
  ]
  const device = resolveLocalDevice(WIN({
    printerName: 'Xprinter XP-80 (POS-80C)',
    runPowerShell: fakePowerShell({ printers })
  }))
  assert.equal(device.path, 'Xprinter XP-80 (POS-80C)')
})

test('Windows: EROIKA_PRINTER_DEVICE es estricto: si no existe no elige otra', () => {
  const device = resolveLocalDevice(WIN({ forcedDevice: 'Impresora Que No Existe' }))
  assert.equal(device.path, null)
  assert.equal(device.reason, 'forced-not-found')
  assert.ok(device.candidates.includes('Xprinter XP-80 (POS-80C)'))
})

test('Windows: sin configuración y con varias impresoras físicas no elige al azar', () => {
  const printers = [
    { Name: 'Impresora comun', DriverName: 'Otra', PortName: 'USB002', PrinterStatus: 'Normal' },
    { Name: 'Xprinter XP-80', DriverName: 'Xprinter XP-80', PortName: 'USB001', PrinterStatus: 'Normal' }
  ]
  // Con el patrón POS la Xprinter gana igual.
  assert.equal(resolveLocalDevice(WIN({ runPowerShell: fakePowerShell({ printers }) })).path, 'Xprinter XP-80')
  // Dos impresoras físicas sin patrón POS: no se elige ninguna.
  const ambiguas = [
    { Name: 'Impresora comun', DriverName: 'Otra', PortName: 'USB002', PrinterStatus: 'Normal' },
    { Name: 'Impresora de escritorio', DriverName: 'Otra', PortName: 'USB003', PrinterStatus: 'Normal' }
  ]
  const device = resolveLocalDevice(WIN({ runPowerShell: fakePowerShell({ printers: ambiguas }) }))
  assert.equal(device.path, null)
  assert.equal(device.reason, 'ambiguous')
})

test('Windows: las impresoras virtuales no son candidatas', () => {
  const soloVirtuales = [
    { Name: 'Microsoft Print to PDF', DriverName: 'Microsoft Print To PDF', PortName: 'PORTPROMPT:', PrinterStatus: 'Normal' },
    { Name: 'Fax', DriverName: 'Microsoft Shared Fax Driver', PortName: 'PORTPROMPT:', PrinterStatus: 'Normal' }
  ]
  const device = resolveLocalDevice(WIN({ runPowerShell: fakePowerShell({ printers: soloVirtuales }) }))
  assert.equal(device.path, null)
  assert.equal(device.reason, 'not-found')
})

test('Windows: detectUsbDevice reporta el VID:PID verificado, no lo inventa', () => {
  const conectada = detectUsbDevice(undefined, undefined, WIN())
  assert.equal(conectada.present, true)
  assert.equal(conectada.name, 'Xprinter XP-80 (POS-80C)')
  assert.equal(conectada.deviceId, 'USB\\VID_0483&PID_5743&MI_00')
  assert.equal(conectada.printer, 'Xprinter XP-80 (POS-80C)')
  assert.equal(conectada.driverBound, true)

  const desconectada = detectUsbDevice(undefined, undefined, WIN({
    runPowerShell: fakePowerShell({ pnp: [] })
  }))
  assert.equal(desconectada.present, false, 'sin el USB no debe decir que está conectada')
  assert.equal(desconectada.name, null)
  assert.equal(desconectada.driverBound, false)
})

test('Windows: la impresora USB sin cola instalada queda como degradada', () => {
  const state = detectUsbDevice(undefined, undefined, WIN({
    runPowerShell: fakePowerShell({ printers: [], pnp: [PNP_DEVICE] })
  }))
  assert.equal(state.present, true)
  assert.equal(state.driverBound, false)
})

test('Windows: nunca se usa CUPS (ni lp ni lpadmin)', async () => {
  const comandos = []
  const escrito = []
  const service = createPrintingService({
    ...WIN(),
    transport: 'auto',
    runCommand: (command, args) => {
      comandos.push(`${command} ${(args || []).join(' ')}`)
      return { stdout: '', stderr: '' }
    },
    writeDevice: (nodePath, data) => escrito.push({ nodePath, bytes: Buffer.byteLength(data) }),
    store: { getState: () => ({ sales: [] }) }
  })

  const status = await service.status()
  assert.equal(status.transport, 'windows-spooler')
  assert.equal(status.device, 'Xprinter XP-80 (POS-80C)')
  assert.equal(status.available, true)

  const result = await service.printTest()
  assert.equal(result.ok, true)
  assert.equal(result.transport, 'windows-spooler')
  assert.equal(result.device, 'Xprinter XP-80 (POS-80C)')
  assert.deepEqual(comandos, [], 'Windows no debe ejecutar comandos de CUPS')
  assert.equal(escrito.length, 1)
  assert.equal(escrito[0].nodePath, 'Xprinter XP-80 (POS-80C)')
})

test('Windows: sin impresora el error es claro y no cae a CUPS', async () => {
  const comandos = []
  const service = createPrintingService({
    ...WIN(),
    transport: 'local',
    runPowerShell: fakePowerShell({ printers: [], pnp: [] }),
    runCommand: (command, args) => {
      comandos.push(`${command} ${(args || []).join(' ')}`)
      return { stdout: '', stderr: '' }
    },
    writeDevice: () => { throw new Error('no debe escribir') },
    store: { getState: () => ({ sales: [] }) }
  })

  const status = await service.status()
  assert.equal(status.available, false)
  assert.equal(status.transport, 'windows-spooler')
  assert.ok(status.message.includes('Windows'), 'el mensaje debe hablar de Windows, no de CUPS')

  await assert.rejects(() => service.printTest(), (error) => {
    assert.equal(error.status, 503)
    assert.ok(error.errors.printer.includes('Windows'))
    return true
  })
  assert.deepEqual(comandos, [], 'no debe intentar CUPS como respaldo')
})

test('Windows: el estado lista las impresoras instaladas cuando no encuentra la POS', async () => {
  const service = createPrintingService({
    ...WIN(),
    runPowerShell: fakePowerShell({ printers: [{ Name: 'Microsoft Print to PDF', DriverName: 'x', PortName: 'PORTPROMPT:' }], pnp: [] }),
    runCommand: () => { throw new Error('CUPS no debe invocarse') },
    writeDevice: () => {},
    store: { getState: () => ({ sales: [] }) }
  })
  const status = await service.status()
  assert.equal(status.available, false)
  assert.ok(status.hint.includes('Microsoft Print to PDF'), 'el hint debe listar las impresoras instaladas')
})

test('el estado de CUPS sin dispositivo local no se rompe (null deref)', async () => {
  const service = createPrintingService({
    platform: 'linux',
    transport: 'cups',
    runCommand: () => ({ stdout: '', stderr: '' }),
    writeDevice: () => {},
    store: { getState: () => ({ sales: [] }) }
  })
  const status = await service.status()
  assert.equal(status.transport, 'cups')
  assert.ok(status.message, 'debe devolver un mensaje, no lanzar')
})

// ── Instalador de Windows ────────────────────────────────────────────────────

const WINDOWS_INSTALLER = path.join(__dirname, '..', 'install', 'windows', 'instalar.ps1')
const WINDOWS_LAUNCHER = path.join(__dirname, '..', 'install', 'windows', 'INSTALAR.bat')

test('el instalador de Windows configura la impresora en el .env', () => {
  const content = fs.readFileSync(WINDOWS_INSTALLER, 'utf8')
  assert.ok(content.includes("EROIKA_PRINTER_TRANSPORT"), 'Debe escribir EROIKA_PRINTER_TRANSPORT')
  assert.ok(content.includes("'local'"), 'El transporte debe ser local (sin CUPS)')
  assert.ok(content.includes('EROIKA_PRINTER_SETTLE_MS'), 'Debe escribir el settle oficial de 400 ms')
  assert.ok(content.includes('EROIKA_PRINTER'), 'Debe escribir el nombre de la impresora')
})

test('el instalador de Windows detecta la impresora y descarta las virtuales', () => {
  const content = fs.readFileSync(WINDOWS_INSTALLER, 'utf8')
  assert.ok(content.includes('Get-Printer'), 'Debe listar las impresoras de Windows')
  assert.ok(content.includes('PORTPROMPT:'), 'Debe identificar las impresoras virtuales')
  assert.ok(content.includes('xprinter'), 'Debe reconocer el patron de impresora POS')
})

test('el instalador de Windows permite forzar la impresora con -Printer', () => {
  const content = fs.readFileSync(WINDOWS_INSTALLER, 'utf8')
  assert.ok(content.includes('[string]$Printer'), 'Debe aceptar el parámetro -Printer')
})

test('el instalador de Windows valida la version de Node.js', () => {
  const content = fs.readFileSync(WINDOWS_INSTALLER, 'utf8')
  assert.ok(content.includes('minNodeMajor'), 'Debe validar la versión de Node')
})

test('el instalador de Windows no guarda claves secretas', () => {
  const content = fs.readFileSync(WINDOWS_INSTALLER, 'utf8')
  assert.ok(!content.includes('sb_secret_'), 'No debe escribir sb_secret_')
  assert.ok(!content.includes('service_role'), 'No debe escribir service_role')
  assert.ok(content.includes('sb_publishable_'), 'Debe usar la clave publicable')
})

test('el hub corre en segundo plano, sin ventana', () => {
  const content = fs.readFileSync(WINDOWS_INSTALLER, 'utf8')
  assert.ok(content.includes('iniciar-eroika.vbs'), 'Debe generar el lanzador sin ventana')
  assert.ok(content.includes('WScript.Shell'), 'El lanzador oculto debe usar WScript.Shell')
  assert.ok(content.includes('shell.Run'), 'Debe arrancar el hub oculto (window style 0)')
  assert.ok(content.includes('"EROika.lnk"'), 'Debe crear el acceso directo')
  assert.ok(content.includes('inicio automatico') || content.includes('autoinicio'), 'Debe configurar el arranque con Windows')
})

test('se puede detener el hub sin abrir el administrador de tareas', () => {
  const content = fs.readFileSync(WINDOWS_INSTALLER, 'utf8')
  assert.ok(content.includes('detener-eroika.bat'), 'Debe generar el script de detención')
  assert.ok(content.includes('hub.pid'), 'Debe usar el archivo de PID del hub')
  assert.ok(content.includes('taskkill'), 'Debe matar el proceso por PID')
})

test('el hub deja su PID y su registro en disco', () => {
  const server = path.join(__dirname, '..', 'src', 'server.js')
  const content = fs.readFileSync(server, 'utf8')
  assert.ok(content.includes('hub.pid'), 'Debe escribir el PID')
  assert.ok(content.includes('hub.log'), 'Debe registrar en archivo (para cuando no hay ventana)')
  assert.ok(content.includes('EADDRINUSE'), 'No debe abrir un segundo hub si ya hay uno')
})

test('INSTALAR.bat delega en instalar.ps1', () => {
  const content = fs.readFileSync(WINDOWS_LAUNCHER, 'utf8')
  assert.ok(content.includes('instalar.ps1'), 'Debe ejecutar instalar.ps1')
  assert.ok(content.includes('ExecutionPolicy'), 'Debe relajar la política de ejecución')
})

test('INSTALAR.bat pide confirmación antes de instalar', () => {
  const content = fs.readFileSync(WINDOWS_LAUNCHER, 'utf8')
  assert.ok(content.includes('choice'), 'Debe pedir confirmación del usuario')
})

test('el instalador resuelve Node solo (sistema → portable → descarga)', () => {
  const content = fs.readFileSync(WINDOWS_INSTALLER, 'utf8')
  assert.ok(content.includes('Get-SystemNode'), 'Debe probar el Node del sistema')
  assert.ok(content.includes('Get-BundledNode'), 'Debe usar el node.exe incluido en el paquete')
  assert.ok(content.includes('nodejs.org'), 'Debe poder descargar Node.js automáticamente')
  assert.ok(content.includes('Install-PortableNode'), 'Debe instalar Node portable')
})

test('el instalador verifica conexión e impresión al terminar', () => {
  const content = fs.readFileSync(WINDOWS_INSTALLER, 'utf8')
  assert.ok(content.includes('/api/health'), 'Debe comprobar el hub local')
  assert.ok(content.includes('/api/printing/status'), 'Debe comprobar la impresora')
  assert.ok(content.includes('/api/printing/test'), 'Debe poder imprimir un ticket de prueba')
  assert.ok(content.includes('ticket de prueba'), 'Debe pedir confirmación antes de imprimir')
})

test('el instalador se puede desinstalar', () => {
  const content = fs.readFileSync(WINDOWS_INSTALLER, 'utf8')
  assert.ok(content.includes('-Desinstalar'), 'Debe aceptar -Desinstalar')
  assert.ok(content.includes('Uninstall-EROika'), 'Debe eliminar accesos directos y carpetas')
})

test('el instalador instala por usuario si C:\\ no permite crear carpetas', () => {
  const content = fs.readFileSync(WINDOWS_INSTALLER, 'utf8')
  assert.ok(content.includes('LOCALAPPDATA'), 'Debe tener carpeta alternativa sin permisos de administrador')
})

test('existe el script que arma los paquetes de Windows', () => {
  const packager = path.join(__dirname, '..', 'Scripts', 'empaquetar-windows.sh')
  assert.ok(fs.existsSync(packager), `No se encontró: ${packager}`)
  const content = fs.readFileSync(packager, 'utf8')
  assert.ok(content.includes('EROika-Para-Windows.zip'), 'Debe generar el paquete liviano')
  assert.ok(content.includes('EROika-Para-Windows-Offline.zip'), 'Debe generar el paquete offline con node.exe')
  assert.ok(content.includes('*.map'), 'Debe excluir los source maps')
})

test('existe el diagnóstico de impresión para la PC del cliente', () => {
  const diagnostico = path.join(__dirname, '..', 'install', 'windows', 'diagnostico.ps1')
  assert.ok(fs.existsSync(diagnostico), `No se encontró: ${diagnostico}`)
  const content = fs.readFileSync(diagnostico, 'utf8')
  assert.ok(content.includes('Get-Printer'), 'Debe listar las impresoras de Windows')
  assert.ok(content.includes('imprimir.ps1'), 'Debe probar WritePrinter sin depender del hub')
  assert.ok(content.includes('/api/printing/status'), 'Debe consultar el estado del hub')
  assert.ok(content.includes('Spooler'), 'Debe revisar el servicio de cola de impresión')
  assert.ok(content.includes('eroika-diagnostico-impresion.txt'), 'Debe dejar un informe')
})

// ===========================================================================
// Estado real de la impresora (no alcanza con que exista en el spooler)
// ===========================================================================

function servicioConImpresora(printers) {
  return createPrintingService({
    platform: 'win32',
    runPowerShell: fakePowerShell({ printers }),
    detectUsbDevice: () => ({ present: true, name: 'usb', driverBound: true })
  })
}

test('la impresora apagada no se reporta como lista', async () => {
  const printers = [{ Name: 'Xprinter XP-80 (POS-80C)', DriverName: 'Xprinter', PortName: 'USB001', PrinterStatus: 'Offline' }]
  const estado = await servicioConImpresora(printers).status()
  assert.equal(estado.state, 'printer-offline')
  assert.equal(estado.available, false)
  assert.ok(estado.message.includes('apagada o desconectada'), `Mensaje: ${estado.message}`)
})

test('la impresora en pausa no se reporta como lista', async () => {
  const printers = [{ Name: 'Xprinter XP-80 (POS-80C)', DriverName: 'Xprinter', PortName: 'USB001', PrinterStatus: 'Paused' }]
  const estado = await servicioConImpresora(printers).status()
  assert.equal(estado.state, 'printer-offline')
  assert.ok(estado.message.includes('en pausa'), `Mensaje: ${estado.message}`)
})

test('la impresora sin papel no se reporta como lista', async () => {
  const printers = [{ Name: 'Xprinter XP-80 (POS-80C)', DriverName: 'Xprinter', PortName: 'USB001', PrinterStatus: 'PaperOut' }]
  const estado = await servicioConImpresora(printers).status()
  assert.equal(estado.state, 'printer-offline')
  assert.ok(estado.message.includes('sin papel'), `Mensaje: ${estado.message}`)
})

test('la impresora marcada como sin conexión no se reporta como lista', async () => {
  const printers = [{ Name: 'Xprinter XP-80 (POS-80C)', DriverName: 'Xprinter', PortName: 'USB001', PrinterStatus: 'Normal', WorkOffline: true }]
  const estado = await servicioConImpresora(printers).status()
  assert.equal(estado.state, 'printer-offline')
  assert.ok(estado.message.includes('sin conexión'), `Mensaje: ${estado.message}`)
})

test('la impresora en estado desconocido sigue siendo utilizable', async () => {
  const printers = [{ Name: 'Xprinter XP-80 (POS-80C)', DriverName: 'Xprinter', PortName: 'USB001', PrinterStatus: 'Unknown' }]
  const estado = await servicioConImpresora(printers).status()
  assert.equal(estado.state, 'ready')
})

// ===========================================================================
// Instalador: actualización real encima de una instalación existente
// ===========================================================================

test('el instalador actualiza encima sin dejar el código viejo', () => {
  const content = fs.readFileSync(WINDOWS_INSTALLER, 'utf8')
  assert.ok(content.includes('src\\src'), 'Debe detectar la instalación anidada heredada')
  assert.ok(content.includes('Remove-Item -Path $hubSrc'), 'Debe borrar el código anterior antes de copiar')
  assert.ok(
    /Copy-Item -Path "\$sourceRoot\\src\\\*" -Destination \$hubSrc -Recurse -Force/.test(content),
    'Debe copiar el contenido de src (con \\*) para que la actualización se aplique'
  )
  assert.ok(content.includes('VERSION.txt'), 'Debe dejar la versión instalada en disco')
})

test('el instalador arranca el hub por ruta absoluta de node', () => {
  const content = fs.readFileSync(WINDOWS_INSTALLER, 'utf8')
  assert.ok(content.includes('Path = [string]$node.Source'), 'Debe resolver la ruta absoluta de node del sistema')
  assert.ok(content.includes('$nodeCmd = "`"$($nodeInfo.Command)`"'), 'Debe usar esa ruta absoluta en los lanzadores')
  assert.ok(!/^\$nodeCmd = "node /m.test(content), 'No debe depender del PATH de la consola')
})

test('el hub vuelve solo si se detiene, y no si el usuario lo detuvo a mano', () => {
  const content = fs.readFileSync(WINDOWS_INSTALLER, 'utf8')
  assert.ok(content.includes('Register-ScheduledTask'), 'Debe registrar una tarea programada')
  assert.ok(content.includes('AtLogOn'), 'Debe arrancar al iniciar la sesión')
  assert.ok(content.includes('RepetitionInterval'), 'Debe tener vigilancia periódica')
  assert.ok(content.includes('vigilar'), 'El watchdog debe avisar al hub que actúa como vigilante')
  assert.ok(content.includes('hub.detenido'), 'La detención manual debe dejar marcador')
  assert.ok(content.includes('TaskName $taskWatch'), 'Debe haber una tarea aparte para la vigilancia')
  assert.ok(content.includes('Startup'), 'Debe conservar la carpeta de inicio como respaldo')
})

test('el desinstalador limpia las tareas programadas', () => {
  const content = fs.readFileSync(WINDOWS_INSTALLER, 'utf8')
  assert.ok(content.includes('Unregister-ScheduledTask'), 'Debe eliminar la tarea programada')
  assert.ok(content.includes('/Delete /TN'), 'Debe eliminar también la tarea creada con schtasks')
})

test('el instalador queda guardado en la PC para actualizar o desinstalar', () => {
  const content = fs.readFileSync(WINDOWS_INSTALLER, 'utf8')
  assert.ok(content.includes('"instalador"'), 'Debe guardar el paquete de instalación')
  assert.ok(content.includes('instalador\\instalar.ps1" -Desinstalar'), 'La desinstalación debe usar la copia local')
  assert.ok(content.includes('$PSScriptRoot'), 'Debe copiar los scripts desde la carpeta del paquete')
})

test('los scripts de Windows son ASCII puro: la consola no rompe los acentos', () => {
  for (const archivo of [WINDOWS_INSTALLER, path.join(__dirname, '..', 'install', 'windows', 'diagnostico.ps1')]) {
    const content = fs.readFileSync(archivo, 'utf8')
    for (const [i, linea] of content.split('\n').entries()) {
      assert.ok(/^[\x00-\x7F]*$/.test(linea), `${path.basename(archivo)}:${i + 1} tiene caracteres no ASCII: ${linea.slice(0, 60)}`)
    }
  }
})

test('el instalador avisa si se ejecuta desde dentro del .zip', () => {
  const content = fs.readFileSync(path.join(__dirname, '..', 'install', 'windows', 'INSTALAR.bat'), 'utf8')
  assert.ok(content.includes('if not exist "%~dp0instalar.ps1"'), 'Debe detectar que falta el paquete')
  assert.ok(content.includes(':zip_no_extraido'), 'Debe tener el mensaje de paquete sin extraer')
  assert.ok(content.includes('Extraer aqui'), 'Debe decir cómo extraer el .zip')
  assert.ok(content.includes('NO instala drivers'), 'Debe aclarar que no instala drivers')
})

test('el reparador de impresora la instala sin drivers del fabricante', () => {
  const reparador = path.join(__dirname, '..', 'install', 'windows', 'instalar-impresora.ps1')
  assert.ok(fs.existsSync(reparador), 'Debe existir instalar-impresora.ps1')
  const content = fs.readFileSync(reparador, 'utf8')
  assert.ok(content.includes('Win32_PnPEntity'), 'Debe mirar los dispositivos USB enchufados')
  assert.ok(content.includes('VID_'), 'Debe mostrar los identificadores USB')
  assert.ok(content.includes('Get-PrinterDriver'), 'Debe usar el driver generico de Windows')
  assert.ok(content.includes('Add-Printer'), 'Debe poder instalar la impresora sola')
  assert.ok(content.includes('usbprint'), 'Debe reconocer la impresora por el servicio usbprint')
  assert.ok(content.includes('MODO SERIE'), 'Debe avisar si la impresora quedo en modo serie')
  assert.ok(content.includes('eroika-reparacion-impresora.txt'), 'Debe dejar un informe')
  assert.ok(content.includes('PASAME ESTE INFORME'), 'Debe pedir el informe si algo falla')
  for (const [i, linea] of content.split('\n').entries()) {
    assert.ok(/^[\x00-\x7F]*$/.test(linea), `instalar-impresora.ps1:${i + 1} tiene caracteres no ASCII`)
  }
})

test('el reparador no depende de un VID:PID fijo', () => {
  const content = fs.readFileSync(path.join(__dirname, '..', 'install', 'windows', 'instalar-impresora.ps1'), 'utf8')
  // Mira TODO lo enchufado y clasifica: sirve para cualquier impresora.
  assert.ok(content.includes('DISPOSITIVOS USB CONECTADOS'), 'Debe listar todo lo enchufado')
  assert.ok(content.includes('IDENTIFICACION DE LA IMPRESORA'), 'Debe clasificar que es cada dispositivo')
  assert.ok(
    content.includes('servicio') && content.includes('usbprint'),
    'Debe identificar por el servicio del driver, no por el numero del fabricante'
  )
})

test('el instalador intenta reparar la impresora cuando Windows no la ve', () => {
  const content = fs.readFileSync(WINDOWS_INSTALLER, 'utf8')
  assert.ok(content.includes('instalar-impresora.ps1'), 'Debe usar el reparador')
  assert.ok(content.includes('Intentando instalar la impresora automaticamente'), 'Debe intentarlo solo')
  assert.ok(content.includes('instalador\\instalar-impresora.ps1" -PruebaTicket'), 'Debe dejar el comando a mano')
})

test('el instalador de la impresora es de un clic y se autoeleva', () => {
  const archivo = path.join(__dirname, '..', 'install', 'windows', 'INSTALAR-IMPRESORA.bat')
  assert.ok(fs.existsSync(archivo), 'Debe existir INSTALAR-IMPRESORA.bat')
  const content = fs.readFileSync(archivo, 'utf8')
  assert.ok(content.includes('instalar-impresora.ps1'), 'Debe ejecutar el reparador')
  assert.ok(content.includes('Extraer aqui'), 'Debe avisar si se ejecuta desde dentro del .zip')
  assert.ok(content.includes('-PruebaTicket'), 'Debe terminar con un ticket de prueba')
  assert.ok(content.includes('pause'), 'Nunca debe cerrarse solo: siempre espera una tecla')
  // cmd.exe exige CRLF: con LF el .bat se cierra solo sin mostrar texto.
  assert.ok(content.includes('\r\n'), 'El .bat debe usar finales de línea CRLF')
  assert.ok(!content.includes('if not exist "%CARPETA%'), 'Sin bloques multilínea: se parsean mal con ciertos finales de línea')
  for (const [i, linea] of content.split('\n').entries()) {
    assert.ok(/^[\x00-\x7F]*$/.test(linea), `INSTALAR-IMPRESORA.bat:${i + 1} tiene caracteres no ASCII`)
  }
})

test('el reparador se autoeleva con permisos de administrador', () => {
  const content = fs.readFileSync(path.join(__dirname, '..', 'install', 'windows', 'instalar-impresora.ps1'), 'utf8')
  assert.ok(content.includes('WindowsBuiltInRole]::Administrator'), 'Debe comprobar los permisos')
  assert.ok(content.includes('-Verb RunAs'), 'Debe volver a abrirse como administrador')
  assert.ok(content.includes('NO DETECTADA'), 'Debe explicar si Windows no ve la impresora')
})

test('el reparador instala primero el driver oficial y cae al de Windows si falta', () => {
  const content = fs.readFileSync(path.join(__dirname, '..', 'install', 'windows', 'instalar-impresora.ps1'), 'utf8')
  assert.ok(content.includes('Get-PrinterDriver'), 'Debe ver los drivers instalados')
  assert.ok(content.includes('Add-Printer'), 'Debe instalar la impresora')
  assert.ok(content.includes('driver generico de Windows'), 'Debe poder usar el driver de Windows como alternativa')
  // El driver del fabricante se instala desde el paquete (sin descargas ni
  // instaladores interactivos), no bajandolo de internet en el momento.
  assert.ok(content.includes('pnputil.exe /add-driver'), 'Instala el driver incluido con pnputil')
  assert.ok(!content.includes('Invoke-WebRequest'), 'No debe descargar nada')
  assert.ok(!content.includes('Start-Process.*xprinter-driver'), 'No debe lanzar el instalador interactivo del fabricante')
})

test('se genera un paquete aparte solo para la impresora', () => {
  const packager = fs.readFileSync(path.join(__dirname, '..', 'Scripts', 'empaquetar-windows.sh'), 'utf8')
  assert.ok(packager.includes('EROika-Impresora.zip'), 'Debe generar el paquete de la impresora')
  assert.ok(packager.includes('INSTALAR-IMPRESORA.bat'), 'Debe incluir el instalador de un clic')
})

test('se incluye el driver oficial de Xprinter y se instala en silencio', () => {
  const carpeta = path.join(__dirname, '..', 'install', 'windows', 'driver')
  assert.ok(fs.existsSync(path.join(carpeta, 'xpposv6.inf')), 'Debe venir el .inf del driver oficial')
  assert.ok(fs.existsSync(path.join(carpeta, 'xpposdrv6.cat')), 'Debe venir el .cat del driver oficial')
  assert.ok(fs.existsSync(path.join(carpeta, 'amd64', 'xpposdrv6.dll')), 'Debe venir el driver de 64 bits')
  const inf = fs.readFileSync(path.join(carpeta, 'xpposv6.inf'), 'utf8')
  assert.ok(inf.includes('Class=Printer'), 'El driver oficial es de impresoras')
  assert.ok(inf.includes('USBPRINT'), 'Se instala sobre el bus de impresoras USB')

  const reparador = fs.readFileSync(path.join(__dirname, '..', 'install', 'windows', 'instalar-impresora.ps1'), 'utf8')
  assert.ok(reparador.includes('pnputil.exe /add-driver'), 'Debe instalar el driver oficial automaticamente')
  assert.ok(reparador.includes('"*.inf"'), 'Debe instalar todos los drivers incluidos')
  assert.ok(reparador.includes("match '(?i)xprinter'"), 'Debe preferir el driver del fabricante al generico')
})

test('la impresora se llama como Windows la ve (por ejemplo EMLPOS-80C)', () => {
  const reparador = fs.readFileSync(path.join(__dirname, '..', 'install', 'windows', 'instalar-impresora.ps1'), 'utf8')
  assert.ok(reparador.includes('nombreDetectado'), 'Debe usar el nombre real del aparato')
  assert.ok(reparador.includes('Nombre real del aparato'), 'Debe mostrarlo en el informe')
  assert.ok(reparador.includes('$PrinterName = $nombreDetectado'), 'Debe crear la impresora con ese nombre')
})

test('el paquete de la impresora lleva el driver adentro', () => {
  const packager = fs.readFileSync(path.join(__dirname, '..', 'Scripts', 'empaquetar-windows.sh'), 'utf8')
  assert.ok(packager.includes('cp -r "$HUB_SOURCE/install/windows/driver" "$STAGE_IMPR/driver"'), 'El zip de la impresora lleva el driver')
  assert.ok(packager.includes('cp -r "$HUB_SOURCE/install/windows/driver" "$STAGE/driver"'), 'El paquete grande tambien lo lleva')
})

test('el hub se puede reiniciar desde la página (eroika://restart)', () => {
  const content = fs.readFileSync(WINDOWS_INSTALLER, 'utf8')
  assert.ok(content.includes('eroika://restart'), 'El lanzador debe reconocer el enlace de reinicio')
  assert.ok(content.includes('taskkill /PID'), 'El reinicio debe detener el hub actual')
  assert.ok(content.includes('reiniciar = True'), 'Debe distinguir reinicio de arranque y de vigilancia')
  assert.ok(content.includes('arg = `"vigilar`"'), 'La vigilancia no debe confundirse con el reinicio')
})
