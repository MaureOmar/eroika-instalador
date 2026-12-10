'use strict'

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawn, execFileSync } = require('node:child_process')
const { HttpError } = require('./service')
const { readSupabaseConfig } = require('./supabase')

const TICKET_WIDTH = 42
const DEFAULT_PRINTER = 'POS-80C'
const DEFAULT_VENDOR_ID = '0483'
const DEFAULT_PRODUCT_ID = '5743'
const DEFAULT_RECONNECT_MS = 5000
const RECONNECT_POLL_MS = 250
const USB_DEVICES_ROOT = '/sys/bus/usb/devices'
const WINDOWS_PLATFORM = 'win32'
const DEFAULT_PRINTER_NAME_PATTERN = /(xprinter|xp[-_ ]?\d{2,4}|pos[-_ ]?\d{2,4})/i
const VIRTUAL_PRINTER_NAME_PATTERN = /(print to pdf|xps document writer|onenote|print to onenote|adobe pdf|^fax$)/i
const VIRTUAL_PRINTER_PORT_PATTERN = /^(portprompt:|file:)/i
const BRANCH_ADDRESSES = {
  1: 'Calle Tucumán',
  2: 'Calle Tomas Guido 576'
}

function isWindowsPlatform(platform = process.platform) {
  return platform === WINDOWS_PLATFORM
}

const CP850_CHARACTERS = {
  'Á': 0xb5,
  'É': 0x90,
  'Í': 0xd6,
  'Ñ': 0xa5,
  'Ó': 0xe0,
  'Ú': 0xe9,
  'Ü': 0x9a,
  'á': 0xa0,
  'é': 0x82,
  'í': 0xa1,
  'ñ': 0xa4,
  'ó': 0xa2,
  'ú': 0xa3,
  'ü': 0x81,
  '°': 0xf8
}

function branchAddress(branch) {
  return BRANCH_ADDRESSES[Number(branch) === 2 ? 2 : 1]
}

function encodeCp850(value) {
  const bytes = []
  for (const character of String(value)) {
    const codePoint = character.codePointAt(0)
    if (codePoint <= 0x7f) {
      bytes.push(codePoint)
      continue
    }
    bytes.push(CP850_CHARACTERS[character] ?? 0x3f)
  }
  return Buffer.from(bytes)
}

function formatMoney(value) {
  const amount = Number(value) || 0
  return new Intl.NumberFormat('es-AR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  }).format(amount)
}

function formatDateTime(value) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (part) => String(part).padStart(2, '0')
  return `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function fitText(value, width = TICKET_WIDTH) {
  const characters = Array.from(String(value ?? ''))
  return characters.length <= width ? characters.join('') : `${characters.slice(0, Math.max(0, width - 3)).join('')}...`
}

function wrapText(value, width = TICKET_WIDTH) {
  const text = String(value ?? '').trim()
  if (!text) return ['']
  const lines = []
  let current = ''
  for (const word of text.split(/\s+/)) {
    const candidate = current ? `${current} ${word}` : word
    if (Array.from(candidate).length <= width) {
      current = candidate
      continue
    }
    if (current) lines.push(current)
    if (Array.from(word).length <= width) {
      current = word
      continue
    }
    const characters = Array.from(word)
    while (characters.length > width) {
      lines.push(characters.splice(0, width).join(''))
    }
    current = characters.join('')
  }
  if (current) lines.push(current)
  return lines.length ? lines : ['']
}

function columns(left, right, width = TICKET_WIDTH) {
  const leftText = fitText(left, width)
  const rightText = fitText(right, width)
  const available = width - Array.from(leftText).length - Array.from(rightText).length
  if (available < 1) return `${leftText}\n${rightText}`
  return `${leftText}${' '.repeat(available)}${rightText}`
}

function saleSubtotal(sale) {
  const value = sale.subtotalGross ?? sale.subtotal
  if (Number.isFinite(Number(value))) return Number(value)
  return (sale.items || []).reduce((total, item) => total + (Number(item.gross ?? item.subtotal) || 0), 0)
}

function saleDiscount(sale) {
  const value = sale.discountTotal
  if (Number.isFinite(Number(value))) return Number(value)
  return (sale.items || []).reduce((total, item) => total + (Number(item.discountAmount) || 0), 0)
}

function buildTicketOperations(sale = {}) {
  const operations = []
  const add = (text, options = {}) => operations.push({ text: String(text ?? ''), ...options })
  const receiptNumber = sale.receiptNumber || sale.ticketNumber || sale.id || ''
  const paymentLabel = sale.paymentLabel || sale.paymentMethodLabel || sale.paymentMethod || 'Efectivo'
  const branch = Number(sale.branch) === 2 ? 2 : 1

  add('ERoika', { align: 1, bold: true })
  add('ACCESORIOS REGALERIA', { align: 1, bold: true })
  add('POR MAYOR Y MENOR', { align: 1, bold: true })
  add(`Dir: ${branchAddress(branch)} - Local ${branch}`, { align: 1 })
  add('Tel: 0263 500-8772', { align: 1 })
  add('-'.repeat(TICKET_WIDTH))
  add('REMITO / FACTURA', { align: 1, bold: true })
  add(`Comprobante: ${receiptNumber}`)
  add(`Fecha: ${formatDateTime(sale.createdAt || sale.date)}`)
  for (const line of wrapText(`Cliente: ${sale.client || 'Consumidor Final'}`)) add(line)
  add(`Cobro: ${sale.saleTypeLabel || (sale.saleType === 'wholesale' ? 'Cobro por Mayor' : 'Cobro por Menor')}`)
  add(`Medio de pago: ${paymentLabel}`)
  add('-'.repeat(TICKET_WIDTH))

  for (const item of sale.items || []) {
    for (const line of wrapText(item.name || 'Producto')) add(line, { bold: true })
    if (item.code || item.sku) add(`Cod. ${item.code || item.sku}`)
    const quantity = Number(item.quantity) || 0
    const unitPrice = Number(item.unitPrice) || 0
    const lineTotal = Number(item.subtotal ?? (unitPrice * quantity)) || 0
    add(columns(`${quantity} x ${formatMoney(unitPrice)}`, formatMoney(lineTotal)))
    if ((Number(item.discountPercent) || 0) > 0) {
      add(columns(`Dto. ${Number(item.discountPercent)}%`, `- ${formatMoney(item.discountAmount)}`))
    }
  }

  if (!(sale.items || []).length) add('Detalle de productos no disponible', { align: 1 })
  add('-'.repeat(TICKET_WIDTH))
  add(columns('Subtotal bruto', formatMoney(saleSubtotal(sale))))
  if (saleDiscount(sale) > 0) add(columns('Descuentos', `- ${formatMoney(saleDiscount(sale))}`))
  add(columns('TOTAL', formatMoney(sale.total), TICKET_WIDTH), { bold: true })
  add(`Medio de pago: ${paymentLabel}`)
  add('')
  add('Gracias por su compra', { align: 1 })
  add('Conserve este comprobante', { align: 1 })
  add('')
  add(`Emitido: ${formatDateTime(new Date().toISOString())}`, { align: 1 })

  return operations
}

function buildThermalTicketText(sale) {
  return buildTicketOperations(sale).map((operation) => operation.text).join('\n')
}

function buildThermalTicketData(sale) {
  const operations = buildTicketOperations(sale)
  const chunks = [Buffer.from([0x1b, 0x40]), Buffer.from([0x1b, 0x74, 0x02])]
  let alignment = 0
  let bold = false

  for (const operation of operations) {
    const nextAlignment = operation.align ?? 0
    const nextBold = operation.bold === true
    if (nextAlignment !== alignment) {
      chunks.push(Buffer.from([0x1b, 0x61, nextAlignment]))
      alignment = nextAlignment
    }
    if (nextBold !== bold) {
      chunks.push(Buffer.from([0x1b, 0x21, nextBold ? 0x01 : 0x00]))
      bold = nextBold
    }
    chunks.push(encodeCp850(`${operation.text}\r\n`))
  }

  if (bold) chunks.push(Buffer.from([0x1b, 0x21, 0x00]))
  if (alignment !== 0) chunks.push(Buffer.from([0x1b, 0x61, 0x00]))
  chunks.push(Buffer.from([0x1b, 0x64, 0x04]))
  chunks.push(Buffer.from([0x1d, 0x56, 0x00]))
  return Buffer.concat(chunks)
}

function buildTestTicketData() {
  const operations = [
    { text: 'ERoika', align: 1, bold: true },
    { text: 'PRUEBA DE IMPRESION', align: 1, bold: true },
    { text: '-'.repeat(TICKET_WIDTH) },
    { text: `Fecha: ${formatDateTime(new Date().toISOString())}` },
    { text: 'Impresora termica de 80 mm', align: 1 },
    { text: '-'.repeat(TICKET_WIDTH) },
    { text: 'Si lees este ticket, la conexion', align: 1 },
    { text: 'y el hub local funcionan correctamente.', align: 1 },
    { text: '' }
  ]
  const chunks = [Buffer.from([0x1b, 0x40]), Buffer.from([0x1b, 0x74, 0x02])]
  let alignment = 0
  let bold = false

  for (const operation of operations) {
    const nextAlignment = operation.align ?? 0
    const nextBold = operation.bold === true
    if (nextAlignment !== alignment) {
      chunks.push(Buffer.from([0x1b, 0x61, nextAlignment]))
      alignment = nextAlignment
    }
    if (nextBold !== bold) {
      chunks.push(Buffer.from([0x1b, 0x21, nextBold ? 0x01 : 0x00]))
      bold = nextBold
    }
    chunks.push(encodeCp850(`${operation.text}\r\n`))
  }

  chunks.push(Buffer.from([0x1b, 0x21, 0x00]))
  chunks.push(Buffer.from([0x1b, 0x61, 0x00]))
  chunks.push(Buffer.from([0x1b, 0x64, 0x04]))
  chunks.push(Buffer.from([0x1d, 0x56, 0x00]))
  return Buffer.concat(chunks)
}

function buildDiagnosticTicketData() {
  const chunks = [Buffer.from([0x1b, 0x40]), Buffer.from([0x1b, 0x74, 0x02])]
  const text = (value) => chunks.push(encodeCp850(`${value}\r\n`))

  text('=== DIAGNOSTICO EROIKA ===')
  text('BLOQUE A: ESC/POS CP850 con CR+LF')
  text('Prueba de impresion 12345 $ 7.440,00')
  text('Local 1 - Calle Tucuman')
  text('------------------------------')
  text('BLOQUE B: mismo texto solo con LF')
  chunks.push(encodeCp850('Prueba de impresion 12345 $ 7.440,00\n'))
  chunks.push(encodeCp850('------------------------------\r\n'))
  text('BLOQUE C: ASCII sin comandos ESC/POS')
  text('PRUEBA ASCII 12345')
  text('------------------------------')
  text('Si lees esto, la impresora imprime.')
  text('')

  chunks.push(Buffer.from([0x1b, 0x21, 0x00]))
  chunks.push(Buffer.from([0x1b, 0x61, 0x00]))
  chunks.push(Buffer.from([0x1b, 0x64, 0x04]))
  chunks.push(Buffer.from([0x1d, 0x56, 0x00]))
  return Buffer.concat(chunks)
}

function runProcess(command, args, input = '') {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'] })
    const stdout = []
    const stderr = []
    let settled = false

    const fail = (error) => {
      if (settled) return
      settled = true
      error.stdout = Buffer.concat(stdout).toString('utf8')
      error.stderr = Buffer.concat(stderr).toString('utf8')
      reject(error)
    }

    child.stdout.on('data', (chunk) => stdout.push(chunk))
    child.stderr.on('data', (chunk) => stderr.push(chunk))
    child.on('error', fail)
    child.stdin.on('error', fail)
    child.on('close', (code) => {
      if (settled) return
      if (code === 0) {
        settled = true
        resolve({
          stdout: Buffer.concat(stdout).toString('utf8'),
          stderr: Buffer.concat(stderr).toString('utf8')
        })
        return
      }
      const error = new Error(`El comando ${command} finalizó con código ${code}.`)
      fail(error)
    })

    child.stdin.end(input)
  })
}

function parseDeviceUri(output, printerName) {
  for (const line of output.split(/\r?\n/)) {
    const separator = line.indexOf(`${printerName}:`)
    if (separator >= 0) return line.slice(separator + printerName.length + 1).trim()
  }
  return null
}

function listLocalNodes(platform = process.platform) {
  if (isWindowsPlatform(platform)) return listPrintersWindows().map((printer) => printer.name)
  const nodes = []
  try {
    for (const entry of fs.readdirSync('/dev/usb')) {
      if (/^lp\d+$/.test(entry)) nodes.push(path.join('/dev/usb', entry))
    }
  } catch {}
  try {
    for (const entry of fs.readdirSync('/dev')) {
      if (/^ttyUSB\d+$/.test(entry) || /^ttyACM\d+$/.test(entry)) nodes.push(path.join('/dev', entry))
    }
  } catch {}
  return nodes
}

function isPortAvailableWindows(port) {
  try {
    const fd = fs.openSync(port, 'r+')
    fs.closeSync(fd)
    return true
  } catch {
    return false
  }
}

function runPowerShell(args) {
  try {
    return execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', ...args], {
      encoding: 'utf8',
      timeout: 10000,
      windowsHide: true
    })
  } catch {
    return ''
  }
}

function isVirtualPrinter(printer = {}) {
  const name = String(printer.name ?? '').trim()
  const port = String(printer.port ?? '').trim()
  if (VIRTUAL_PRINTER_PORT_PATTERN.test(port)) return true
  return VIRTUAL_PRINTER_NAME_PATTERN.test(name)
}

function normalizePrinterName(value) {
  return String(value ?? '').trim().replace(/\s+/g, ' ').toLowerCase()
}

function findPrinterByName(printers, name) {
  const wanted = normalizePrinterName(name)
  return printers.find((printer) => normalizePrinterName(printer.name) === wanted) || null
}

/**
 * Impresoras instaladas en el spooler de Windows, con el detalle necesario
 * para elegir la POS sin depender del orden en que Windows las devuelve.
 */
function listPrintersWindows(run = runPowerShell) {
  const output = run([
    '-Command',
    'Get-Printer | Select-Object Name,DriverName,PortName,PrinterStatus,WorkOffline,JobCount | ConvertTo-Json -Compress'
  ])
  let parsed = null
  try {
    parsed = JSON.parse(String(output ?? '').trim() || 'null')
  } catch {
    parsed = null
  }
  const rows = Array.isArray(parsed) ? parsed : parsed ? [parsed] : []
  return rows
    .map((row) => {
      const name = String(row?.Name ?? '').trim()
      const port = String(row?.PortName ?? '').trim()
      return {
        name,
        driver: String(row?.DriverName ?? '').trim(),
        port,
        status: String(row?.PrinterStatus ?? '').trim(),
        workOffline: row?.WorkOffline === true,
        jobs: Number(row?.JobCount ?? 0),
        virtual: isVirtualPrinter({ name, port })
      }
    })
    .filter((printer) => printer.name)
}

function listLocalNodesWindows(run = runPowerShell) {
  return listPrintersWindows(run).map((printer) => printer.name)
}

function isPrinterAvailableWindows(printerName, run = runPowerShell) {
  const output = run([
    '-Command',
    `(Get-Printer -Name '${String(printerName).replace(/'/g, "''")}' -ErrorAction SilentlyContinue) -ne $null`
  ])
  return String(output ?? '').trim().toLowerCase() === 'true'
}

/**
 * Motivo por el que una impresora instalada NO acepta trabajos.
 *
 * Que exista en el spooler no alcanza: puede estar apagada, en pausa, sin papel
 * o marcada como "sin conexión". Devuelve `null` si puede imprimir.
 */
function printerBlockReason(printer) {
  if (!printer) return 'no está instalada en Windows'
  if (printer.workOffline) return 'está marcada como "sin conexión" en Windows'
  const estado = String(printer.status ?? '').toLowerCase().replace(/[\s_-]/g, '')
  const bloqueos = {
    offline: 'está apagada o desconectada (Windows la reporta fuera de línea)',
    paused: 'está en pausa',
    paperout: 'está sin papel',
    paperjam: 'tiene papel atascado',
    error: 'tiene un error de impresión',
    tonerout: 'se quedó sin tinta o sin rollo',
    notavailable: 'no está disponible',
    pendingdeletion: 'está en proceso de eliminación',
    outputbinfull: 'tiene la bandeja de salida llena'
  }
  return bloqueos[estado] ?? null
}

function usbIdentity(nodePath, platform = process.platform) {
  if (isWindowsPlatform(platform)) return null
  const className = nodePath.startsWith('/dev/usb/') ? 'usb' : 'tty'
  let current
  try {
    current = fs.realpathSync(path.join('/sys/class', className, path.basename(nodePath)))
  } catch {
    return null
  }
  while (current && current !== '/') {
    try {
      const vendor = fs.readFileSync(path.join(current, 'idVendor'), 'utf8').trim()
      const product = fs.readFileSync(path.join(current, 'idProduct'), 'utf8').trim()
      if (vendor && product) return { vendor, product }
    } catch {}
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }
  return null
}

function isWritable(nodePath, platform = process.platform, run = runPowerShell) {
  if (isWindowsPlatform(platform)) return isPrinterAvailableWindows(nodePath, run)
  try {
    fs.accessSync(nodePath, fs.constants.W_OK)
    return true
  } catch {
    return false
  }
}

/**
 * Elige la impresora instalada en Windows sin depender del orden del spooler.
 *
 * Prioridad: nombre forzado (EROIKA_PRINTER_DEVICE, estricto: si no existe no
 * se elige otra) → nombre configurado (EROIKA_PRINTER) → impresora física cuyo
 * nombre coincide con el patron POS → única impresora física → error con la
 * lista de candidatas. Nunca se usa la primera impresora del sistema: Windows
 * 11 trae "Microsoft Print to PDF"/"XPS"/"Fax" que capturarían los tickets.
 */
function resolveLocalDeviceWindows({ forcedDevice, preferredName } = {}, run = runPowerShell) {
  const printers = listPrintersWindows(run)
  const nodes = printers.map((printer) => printer.name)
  const physical = printers.filter((printer) => !printer.virtual)

  if (forcedDevice) {
    const forced = findPrinterByName(printers, forcedDevice)
    if (!forced) {
      return {
        path: null,
        writable: false,
        reason: 'forced-not-found',
        identity: null,
        nodes,
        candidates: nodes
      }
    }
    const bloqueo = printerBlockReason(forced)
    return {
      path: forced.name,
      writable: !bloqueo,
      reason: bloqueo ? 'printer-blocked' : 'ok',
      block: bloqueo,
      identity: null,
      nodes
    }
  }

  const configured = preferredName ? findPrinterByName(printers, preferredName) : null
  const patterned = physical.find((printer) => DEFAULT_PRINTER_NAME_PATTERN.test(printer.name)) || null
  const single = physical.length === 1 ? physical[0] : null
  const selected = configured || patterned || single || null

  if (!selected) {
    return {
      path: null,
      writable: false,
      reason: physical.length > 1 ? 'ambiguous' : 'not-found',
      identity: null,
      nodes,
      candidates: nodes
    }
  }

  const bloqueo = printerBlockReason(selected)
  return {
    path: selected.name,
    writable: !bloqueo,
    reason: bloqueo ? 'printer-blocked' : 'ok',
    block: bloqueo,
    identity: null,
    nodes
  }
}

function resolveLocalDevice(options = {}) {
  const platform = options.platform || process.platform
  const run = options.runPowerShell || runPowerShell
  const forcedDevice = options.forcedDevice || null
  const preferredName = options.printerName || null
  const vendorId = String(options.vendorId || DEFAULT_VENDOR_ID).toLowerCase()
  const productId = String(options.productId || DEFAULT_PRODUCT_ID).toLowerCase()

  if (isWindowsPlatform(platform)) {
    return resolveLocalDeviceWindows({ forcedDevice, preferredName }, run)
  }

  const nodes = listLocalNodes(platform)
  const described = nodes.map((nodePath) => ({ nodePath, identity: usbIdentity(nodePath, platform) }))
  const matching = described.find((candidate) => (
    candidate.identity &&
    candidate.identity.vendor.toLowerCase() === vendorId &&
    candidate.identity.product.toLowerCase() === productId
  ))
  const forced = forcedDevice
    ? { nodePath: forcedDevice, identity: usbIdentity(forcedDevice, platform) }
    : null
  const selected = forced || matching || described.find((candidate) => candidate.nodePath.startsWith('/dev/usb/lp')) || described[0] || null

  if (!selected) {
    return { path: null, writable: false, reason: 'not-found', identity: null, nodes }
  }

  const writable = isWritable(selected.nodePath, platform, run)
  return {
    path: selected.nodePath,
    writable,
    reason: writable ? 'ok' : 'permission',
    identity: selected.identity,
    nodes
  }
}

function readSysfsValue(devicePath, name) {
  try {
    return fs.readFileSync(path.join(devicePath, name), 'utf8').trim()
  } catch {
    return ''
  }
}

function hasUsblpDriver(deviceName, devicesRoot = USB_DEVICES_ROOT, platform = process.platform) {
  if (isWindowsPlatform(platform)) return false
  let entries = []
  try {
    entries = fs.readdirSync(devicesRoot)
  } catch {
    return false
  }
  for (const entry of entries) {
    if (!entry.startsWith(`${deviceName}:`)) continue
    try {
      const driver = fs.readlinkSync(path.join(devicesRoot, entry, 'driver'))
      if (driver.includes('usblp')) return true
    } catch {}
  }
  return false
}

/**
 * Dispositivo USB fisico de la impresora, verificado por VID:PID.
 *
 * En Windows no hay /sys: se consulta Win32_PnPEntity para confirmar que el
 * 0483:5743 esta realmente conectado. No se reporta nada inventado: si el
 * dispositivo no esta enchufado, `present` es false aunque haya impresoras
 * instaladas en el spooler.
 */
function detectUsbDevice(vendorId = DEFAULT_VENDOR_ID, productId = DEFAULT_PRODUCT_ID, options = {}) {
  const platform = options.platform || process.platform
  const run = options.runPowerShell || runPowerShell
  const vendor = String(vendorId || DEFAULT_VENDOR_ID).trim().toLowerCase()
  const product = String(productId || DEFAULT_PRODUCT_ID).trim().toLowerCase()

  if (isWindowsPlatform(platform)) {
    const printers = listPrintersWindows(run)
    const output = run([
      '-Command',
      `Get-CimInstance Win32_PnPEntity | Where-Object { $_.DeviceID -like 'USB\\VID_${vendor.toUpperCase()}&PID_${product.toUpperCase()}*' } | Select-Object Name,DeviceID | ConvertTo-Json -Compress`
    ])
    let parsed = null
    try {
      parsed = JSON.parse(String(output ?? '').trim() || 'null')
    } catch {
      parsed = null
    }
    const devices = Array.isArray(parsed) ? parsed : parsed ? [parsed] : []
    const device = devices[0] || null
    const printer = device ? findPrinterByName(printers, device.Name) : null
    return {
      present: Boolean(device),
      reason: device ? 'ok' : 'not-found',
      name: device ? String(device.Name ?? '').trim() : null,
      deviceId: device ? String(device.DeviceID ?? '').trim() : null,
      vendor,
      product,
      printer: printer ? printer.name : null,
      driverBound: Boolean(printer)
    }
  }

  const devicesRoot = options.devicesRoot || USB_DEVICES_ROOT
  let entries = []
  try {
    entries = fs.readdirSync(devicesRoot)
  } catch {
    return { present: false, reason: 'sysfs-unavailable' }
  }

  for (const entry of entries) {
    const devicePath = path.join(devicesRoot, entry)
    const deviceVendor = readSysfsValue(devicePath, 'idVendor').toLowerCase()
    const deviceProduct = readSysfsValue(devicePath, 'idProduct').toLowerCase()
    if (deviceVendor !== vendor || deviceProduct !== product) continue
    const busNumber = readSysfsValue(devicePath, 'busnum')
    const deviceNumber = readSysfsValue(devicePath, 'devnum')
    const node = busNumber && deviceNumber
      ? `/dev/bus/usb/${busNumber.padStart(3, '0')}/${deviceNumber.padStart(3, '0')}`
      : null
    return {
      present: true,
      name: entry,
      bus: busNumber,
      device: deviceNumber,
      node,
      driverBound: hasUsblpDriver(entry, devicesRoot, platform)
    }
  }

  return { present: false, reason: 'not-found' }
}

function sleepSync(milliseconds) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds)
}

function resolvePrinterScriptPath() {
  const candidates = [
    path.join(__dirname, '..', 'imprimir.ps1'),
    path.join(__dirname, '..', 'install', 'windows', 'imprimir.ps1')
  ]
  return candidates.find((candidate) => fs.existsSync(candidate)) || candidates[0]
}

function writeToDevice(nodePath, data, options = {}) {
  const buffer = Buffer.isBuffer(data) ? data : Buffer.from(String(data))
  const settleMs = Number(options.settleMs ?? 400)
  const platform = options.platform || process.platform

  if (isWindowsPlatform(platform)) {
    writeToDeviceWindows(nodePath, buffer)
    sleepSync(settleMs)
    return
  }

  const timeoutMs = Number(options.timeoutMs ?? 5000)
  const descriptor = fs.openSync(nodePath, fs.constants.O_WRONLY | fs.constants.O_NONBLOCK)
  try {
    let offset = 0
    const deadline = Date.now() + timeoutMs
    while (offset < buffer.length) {
      let written = 0
      try {
        written = fs.writeSync(descriptor, buffer, offset, buffer.length - offset, null)
      } catch (error) {
        if (error.code === 'EAGAIN') {
          if (Date.now() > deadline) {
            throw new Error(`La impresora no aceptó los datos en ${timeoutMs} ms.`)
          }
          sleepSync(20)
          continue
        }
        throw error
      }
      offset += written
    }
    sleepSync(settleMs)
  } finally {
    fs.closeSync(descriptor)
  }
}

function writeToDeviceWindows(printerName, buffer) {
  const scriptPath = resolvePrinterScriptPath()
  if (!fs.existsSync(scriptPath)) {
    throw new Error(`No se encontró el script de impresión: ${scriptPath}`)
  }
  const tmpFile = path.join(os.tmpdir(), `eroika-print-${Date.now()}-${process.pid}.bin`)
  fs.writeFileSync(tmpFile, buffer)
  try {
    const output = execFileSync('powershell', [
      '-NoProfile', '-ExecutionPolicy', 'Bypass',
      '-File', scriptPath,
      '-Printer', printerName,
      '-DataFile', tmpFile
    ], { encoding: 'utf8', timeout: 30000, windowsHide: true })
    if (!output.includes('OK')) {
      throw new Error(`PowerShell no confirmó la impresión: ${output.trim()}`)
    }
  } catch (error) {
    const detail = error.stderr?.trim() || error.stdout?.trim() || error.message
    throw new Error(`No se pudo imprimir en "${printerName}" via WritePrinter: ${detail}`)
  } finally {
    try { fs.unlinkSync(tmpFile) } catch {}
  }
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

/**
 * Estado de impresión normalizado para la app: el cliente decide la interfaz
 * a partir de este estado, no de textos sueltos.
 */
function resolvePrintState(status = {}) {
  if (status.available) return 'ready'
  if (status.error) return 'error'
  if (status.degraded) return 'degraded'
  if (!status.device) return 'no-printer'
  return 'printer-offline'
}

function decodeJwtPayload(token) {
  try {
    const partes = String(token).split('.')
    if (partes.length < 2) return null
    return JSON.parse(Buffer.from(partes[1], 'base64url').toString('utf8'))
  } catch {
    return null
  }
}

/**
 * Estado de autenticación del pedido. El hub no valida por su cuenta: comprueba
 * el token contra Supabase y responde solo si es válido. Nunca expone el nombre
 * del operario, la sucursal ni credenciales.
 */
async function authState(accessToken, fetchImpl = fetch) {
  const token = String(accessToken ?? '').trim()
  if (!token) return { state: 'missing' }

  const payload = decodeJwtPayload(token)
  if (!payload) return { state: 'invalid' }
  const expira = Number(payload.exp ?? 0)
  if (expira && expira * 1000 <= Date.now()) return { state: 'expired' }

  const { url, key, configured } = readSupabaseConfig()
  if (!configured) return { state: 'unknown' }
  try {
    const response = await fetchImpl(`${url}/auth/v1/user`, {
      method: 'GET',
      headers: { apikey: key, Authorization: `Bearer ${token}` }
    })
    if (response.ok) return { state: 'ok' }
    if (response.status === 401 || response.status === 403) return { state: 'invalid' }
    return { state: 'unknown' }
  } catch {
    return { state: 'unknown' }
  }
}

function createPrintingService(options = {}) {
  // `options.store` se conserva por compatibilidad, pero el hub ya no lee ni
  // escribe una base propia: la venta se resuelve siempre contra Supabase.
  const platform = options.platform || process.platform
  const isWindows = isWindowsPlatform(platform)
  const printerName = String(options.printerName || process.env.EROIKA_PRINTER || DEFAULT_PRINTER).trim()
  const runCommand = options.runCommand || runProcess
  const transport = String(options.transport || process.env.EROIKA_PRINTER_TRANSPORT || 'auto').trim().toLowerCase()
  const forcedDevice = options.device || process.env.EROIKA_PRINTER_DEVICE || null
  const vendorId = options.vendorId || process.env.EROIKA_PRINTER_VENDOR_ID || DEFAULT_VENDOR_ID
  const productId = options.productId || process.env.EROIKA_PRINTER_PRODUCT_ID || DEFAULT_PRODUCT_ID
  const writeDevice = options.writeDevice || ((nodePath, data) => writeToDevice(nodePath, data, { settleMs, platform }))
  const resolveDevice = options.resolveDevice || (() => resolveLocalDevice({
    forcedDevice,
    printerName,
    vendorId,
    productId,
    platform,
    runPowerShell: options.runPowerShell
  }))
  const waitForPrint = options.waitForPrint !== false
  const waitMs = Number(options.waitMs ?? process.env.EROIKA_PRINTER_WAIT_MS ?? 2500)
  const settleMs = Number(options.settleMs ?? process.env.EROIKA_PRINTER_SETTLE_MS ?? 400)
  const reconnectMs = Number(options.reconnectMs ?? process.env.EROIKA_PRINTER_RECONNECT_MS ?? DEFAULT_RECONNECT_MS)
  const reconnectPollMs = Number(options.reconnectPollMs ?? process.env.EROIKA_PRINTER_RECONNECT_POLL_MS ?? RECONNECT_POLL_MS)
  const detectDevice = options.detectUsbDevice || (() => detectUsbDevice(vendorId, productId, {
    platform,
    runPowerShell: options.runPowerShell
  }))
  const resolveSale = options.resolveSale || null

  function usbState() {
    try {
      return detectDevice()
    } catch {
      return { present: false, reason: 'error' }
    }
  }

  async function jobIsPending(jobId) {
    if (!jobId) return false
    try {
      const result = await runCommand('lpstat', ['-W', 'not-completed', '-o'])
      return result.stdout.includes(jobId)
    } catch {
      return null
    }
  }

  async function waitForJobStart(jobId) {
    if (!waitForPrint || !jobId) return true
    const deadline = Date.now() + Math.max(500, waitMs)
    while (Date.now() < deadline) {
      const pending = await jobIsPending(jobId)
      if (pending === false) return true
      await delay(250)
    }
    return false
  }

  async function cancelJob(jobId) {
    if (!jobId) return
    try {
      await runCommand('cancel', [jobId])
    } catch {}
  }

  if (!printerName || printerName.length > 64 || /[<>:"|?*\\\u0000-\u001f]/.test(printerName)) {
    throw new Error('El nombre de la impresora no es válido.')
  }

  function localStatus(device, usb = null) {
    const state = usb || usbState()
    const usbInfo = state.present
      ? { vendor: String(vendorId).toLowerCase(), product: String(productId).toLowerCase(), device: state.name, printer: state.printer ?? null, driverBound: state.driverBound === true }
      : null
    const degraded = state.present === true && state.driverBound !== true
    const candidates = device.candidates && device.candidates.length
      ? device.candidates.join(', ')
      : null

    if (!device.path) {
      return {
        printer: printerName,
        available: false,
        enabled: false,
        default: false,
        device: null,
        transport: isWindows ? 'windows-spooler' : 'usb-direct',
        width: 80,
        mode: 'ESC/POS',
        usb: usbInfo,
        degraded,
        message: isWindows
          ? device.reason === 'forced-not-found'
            ? `La impresora "${forcedDevice}" no está instalada en Windows. Verificá el nombre en Impresoras y escáneres.`
            : device.reason === 'ambiguous'
              ? 'Hay varias impresoras instaladas y no se pudo saber cuál es la POS. Configurá EROIKA_PRINTER con el nombre exacto en el .env del hub.'
              : 'No se detectó ninguna impresora POS instalada en Windows. Conectá la impresora por USB y que Windows la instale (Impresoras y escáneres).'
          : degraded
            ? 'La impresora USB está conectada pero el sistema todavía no le asignó el puerto /dev/usb/lpN. El hub la reconecta solo apenas el sistema la vuelve a enumerar.'
            : 'No se detectó la impresora USB local: está apagada o desconectada.',
        hint: isWindows
          ? `Instalá la impresora en Windows (Impresoras y escáneres → Agregar impresora) y anotá el nombre exacto${candidates ? `. Impresoras instaladas: ${candidates}` : ''}. Luego reiniciá el hub.`
          : degraded
            ? 'Desenchufá y volvé a enchufar el cable USB (o apagá y encendé la impresora) y reintentá en unos segundos. La venta ya quedó registrada y podés reimprimir el ticket sin duplicarla.'
            : 'Encendé la impresora y esperá un segundo: el hub la reconnecta sola. Si sigue igual, probá con otro cable o puerto USB.'
      }
    }
    return {
      printer: printerName,
      available: device.writable,
      enabled: true,
      default: true,
      device: device.path,
      transport: isWindows ? 'windows-spooler' : 'usb-direct',
      width: 80,
      mode: 'ESC/POS',
      usb: usbInfo || device.identity,
      degraded: false,
      message: device.writable
        ? isWindows
          ? `Impresora "${device.path}" detectada en Windows. Los tickets salen al instante via WritePrinter.`
          : `Impresora local conectada en ${device.path}. Los tickets salen al instante.`
        : isWindows
          ? `La impresora "${device.path}" está instalada pero ${device.block || 'no está disponible'}.`
          : `La impresora está en ${device.path} pero el hub no tiene permiso de escritura.`,
      hint: device.writable
        ? null
        : isWindows
          ? `Revisá la impresora (encendida, conectada y con papel) y mirá Impresoras y escáneres → "${device.path}". La venta ya quedó registrada: podés reimprimir el ticket sin duplicarla.`
          : 'Ejecutá "bash Scripts/setup-impresora.sh instalar" (pide sudo) y reiniciá el hub.'
    }
  }

  async function cupsStatus(localDevice = null) {
    const device = localDevice || resolveDevice()
    try {
      const [enabledResult, detailsResult, defaultResult, devicesResult] = await Promise.all([
        runCommand('lpstat', ['-e']),
        runCommand('lpstat', ['-p']),
        runCommand('lpstat', ['-d']),
        runCommand('lpstat', ['-v'])
      ])
      const enabledPrinters = enabledResult.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
      const enabled = enabledPrinters.includes(printerName)
      const available = enabled && detailsResult.stdout.includes(printerName)
      const isDefault = defaultResult.stdout.includes(printerName)
      const device = parseDeviceUri(devicesResult.stdout, printerName)
      const disabled = /deshabilitada|disabled/i.test(detailsResult.stdout)
      const missingLocalDevice = !(localDevice && localDevice.path)

      return {
        printer: printerName,
        available,
        enabled,
        default: isDefault,
        device,
        transport: 'cups',
        width: 80,
        mode: 'ESC/POS',
        message: available
          ? isDefault
            ? 'Impresora lista para emitir tickets.'
            : 'Impresora lista; el hub usará este destino de forma explícita.'
          : enabled
            ? 'La impresora existe, pero no acepta trabajos.'
            : 'La impresora no está habilitada en CUPS.',
        hint: disabled
          ? 'El hub la habilita automáticamente al imprimir.'
          : missingLocalDevice
            ? 'No se detectó /dev/usb/lpN: si la impresora está por USB, apagá y encendé la impresora para que el sistema la enumere.'
            : null
      }
    } catch (error) {
      return {
        printer: printerName,
        available: false,
        enabled: false,
        default: false,
        device: null,
        transport: 'cups',
        width: 80,
        mode: 'ESC/POS',
        message: 'No se pudo consultar CUPS. Verificá que el servicio de impresión esté activo.',
        error: error.message
      }
    }
  }

  async function status(context = {}) {
    const base = await resolveStatus()
    return {
      ...base,
      state: resolvePrintState(base),
      auth: await authState(context.accessToken)
    }
  }

  async function resolveStatus() {
    if (isWindows) return localStatus(resolveDevice())
    if (transport !== 'cups') {
      const device = resolveDevice()
      if (device.path || transport !== 'auto') return localStatus(device)
      const state = usbState()
      if (state.present === true) {
        const cups = await cupsStatus(device)
        return {
          ...localStatus(device, state),
          cups: { available: cups.available, device: cups.device, message: cups.message }
        }
      }
    }
    return cupsStatus()
  }

  async function submitViaCups(data, title) {
    const result = await runCommand(
      'lp',
      ['-d', printerName, '-o', 'raw', '-t', title, '-'],
      data
    )
    const output = `${result.stdout}\n${result.stderr}`.trim()
    const jobId = output.match(/request id is\s+([^\s]+)/i)?.[1] ?? output.match(new RegExp(`${printerName}-\\d+`, 'i'))?.[0] ?? null
    const started = await waitForJobStart(jobId)
    if (started === false) {
      await cancelJob(jobId)
      throw new HttpError(503, {
        printer: `La impresora ${printerName} no está conectada o no responde. Se canceló el trabajo para no acumular la cola.`
      })
    }
    return { printer: printerName, jobId, queuedAt: new Date().toISOString() }
  }

  function unavailableMessage() {
    if (isWindows) {
      return 'No se detectó ninguna impresora POS instalada en Windows. Conectá la impresora por USB, instalala en Impresoras y escáneres (driver oficial del fabricante) y reintentá. La venta ya quedó registrada y podés reimprimir el ticket sin duplicarla.'
    }
    const state = usbState()
    if (state.present === true && state.driverBound !== true) {
      return 'La impresora USB está conectada pero el sistema todavía no le asignó el puerto /dev/usb/lpN. Desenchufá y volvé a enchufar el cable USB (o apagá y encendé la impresora) y reintentá en unos segundos. La venta ya quedó registrada y podés reimprimir el ticket sin duplicarla.'
    }
    return 'No se detectó la impresora USB local: está apagada o desconectada. Encendé la impresora y reintentá en unos segundos. La venta ya quedó registrada y podés reimprimir el ticket sin duplicarla.'
  }

  async function resolveWithReconnect(initialDevice) {
    if (initialDevice?.path) return { device: initialDevice, recovered: false, waitedMs: 0 }
    const startedAt = Date.now()
    const deadline = startedAt + Math.max(0, reconnectMs)
    let device = initialDevice || resolveDevice()
    while (!device.path && Date.now() < deadline) {
      await delay(Math.min(reconnectPollMs, Math.max(50, deadline - Date.now())))
      device = resolveDevice()
    }
    return { device, recovered: Boolean(device.path), waitedMs: Date.now() - startedAt }
  }

  async function submit(data, title) {
    const startedAt = Date.now()

    if (transport !== 'cups') {
      let device = resolveDevice()
      if (!device.path) {
        const state = usbState()
        const shouldWait = transport !== 'auto' || state.present === true
        if (shouldWait) {
          const attempt = await resolveWithReconnect(device)
          device = attempt.device
          if (device.path) {
            console.log(`[impresora] ${device.path} detectada tras ${attempt.waitedMs} ms de reconexión`)
          }
        }
      }
      if (device.path) {
        if (!device.writable) {
          throw new HttpError(503, {
            printer: isWindows
              ? `La impresora "${device.path}" está instalada pero no está disponible. Verificá que esté encendida y conectada en Impresoras y escáneres.`
              : `La impresora ${device.path} está conectada pero el hub no tiene permiso de escritura. Ejecutá "bash Scripts/setup-impresora.sh instalar" y reiniciá el hub.`
          })
        }
        try {
          writeDevice(device.path, data)
          return {
            ok: true,
            printer: printerName,
            transport: isWindows ? 'windows-spooler' : 'usb-direct',
            device: device.path,
            latencyMs: Date.now() - startedAt,
            queuedAt: new Date().toISOString()
          }
        } catch (error) {
          if (error.code === 'ENOENT') {
            const retry = await resolveWithReconnect(resolveDevice())
            if (retry.device.path && retry.device.writable) {
              try {
                writeDevice(retry.device.path, data)
                return {
                  ok: true,
                  printer: printerName,
                  transport: isWindows ? 'windows-spooler' : 'usb-direct',
                  device: retry.device.path,
                  recovered: true,
                  latencyMs: Date.now() - startedAt,
                  queuedAt: new Date().toISOString()
                }
              } catch (retryError) {
                throw new HttpError(503, { printer: `No se pudo escribir en ${retry.device.path}: ${retryError.message}` })
              }
            }
          }
          throw new HttpError(503, { printer: `No se pudo escribir en ${device.path}: ${error.message}` })
        }
      }
      if (isWindows || transport !== 'auto' || usbState().present === true) {
        throw new HttpError(503, { printer: unavailableMessage() })
      }
    }

    if (isWindows) {
      throw new HttpError(503, { printer: unavailableMessage() })
    }

    try {
      const result = await submitViaCups(data, title)
      return { ...result, ok: true, transport: 'cups', latencyMs: Date.now() - startedAt }
    } catch (error) {
      if (error instanceof HttpError) throw error
      const detail = error.stderr?.trim() || error.message
      try {
        await runCommand('lpadmin', ['-p', printerName, '-E'])
        await delay(600)
        const result = await submitViaCups(data, title)
        return { ...result, ok: true, transport: 'cups', recovered: true, latencyMs: Date.now() - startedAt }
      } catch (retryError) {
        if (retryError instanceof HttpError) throw retryError
        const localHint = transport === 'auto'
          ? ' La impresora USB tampoco está conectada: encendela y reintentá en unos segundos. La venta ya quedó registrada y podés reimprimir el ticket sin duplicarla.'
          : ''
        throw new HttpError(503, {
          printer: `No se pudo imprimir en ${printerName}. ${retryError.stderr?.trim() || retryError.message || detail}${localHint}`
        })
      }
    }
  }

  async function printSale(receiptNumber, context = {}) {
    const normalizedReceiptNumber = String(receiptNumber ?? '').trim()
    const saleId = String(context.saleId ?? '').trim()
    if (!normalizedReceiptNumber && !saleId) {
      throw new HttpError(400, { receiptNumber: 'El número de comprobante es obligatorio.' })
    }

    let sale = null
    if (typeof resolveSale === 'function') {
      sale = await resolveSale({
        receiptNumber: normalizedReceiptNumber,
        saleId,
        accessToken: context.accessToken ?? null
      })
    }

    // El hub nunca imprime datos propios: la venta vive en Supabase. Si no
    // está allí, no existe el comprobante y no se debe imprimir nada.
    if (!sale) {
      throw new HttpError(404, {
        receiptNumber: 'No se encontró el comprobante en Supabase. Revisá el número o reimprimilo desde el historial de la app.'
      })
    }

    const ticketLabel = normalizedReceiptNumber || sale.receiptNumber || sale.ticketNumber || sale.id
    const result = await submit(buildThermalTicketData(sale), `Remito-${ticketLabel}`)
    return { ...result, receiptNumber: ticketLabel }
  }

  async function printTest() {
    return submit(buildTestTicketData(), 'Prueba-Eroika')
  }

  async function printDiagnostic() {
    return submit(buildDiagnosticTicketData(), 'Diagnostico-Eroika')
  }

  return {
    status,
    printSale,
    printTest,
    printDiagnostic
  }
}

module.exports = {
  BRANCH_ADDRESSES,
  DEFAULT_PRINTER,
  DEFAULT_PRODUCT_ID,
  DEFAULT_VENDOR_ID,
  TICKET_WIDTH,
  branchAddress,
  buildDiagnosticTicketData,
  buildTestTicketData,
  buildThermalTicketData,
  buildThermalTicketText,
  createPrintingService,
  detectUsbDevice,
  encodeCp850,
  resolveLocalDevice,
  runProcess,
  writeToDevice
}
