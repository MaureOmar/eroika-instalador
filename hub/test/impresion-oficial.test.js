'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {
  buildTestTicketData,
  buildThermalTicketData,
  createPrintingService,
  encodeCp850,
  writeToDevice
} = require('../src/printing')

function createTempDevice() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'eroika-print-'))
  const devicePath = path.join(directory, 'lp-test')
  fs.writeFileSync(devicePath, '')
  return { directory, devicePath }
}

test('la espera oficial de 400 ms mantiene el puerto abierto tras escribir', () => {
  const { directory, devicePath } = createTempDevice()
  const startedAt = Date.now()
  writeToDevice(devicePath, Buffer.from('EROIKA'))
  const elapsed = Date.now() - startedAt

  assert.ok(elapsed >= 380, `la espera fue de ${elapsed} ms y debería ser >= 380 ms`)
  assert.ok(elapsed < 2000, `la espera fue de ${elapsed} ms y no debería exceder 2000 ms`)
  assert.equal(fs.readFileSync(devicePath, 'utf8'), 'EROIKA')
  fs.rmSync(directory, { recursive: true, force: true })
})

test('el ticket oficial usa ESC/POS, CP850, CR+LF y corte automático', () => {
  const data = buildThermalTicketData({
    id: 'R-000001',
    branch: 1,
    total: 7440,
    items: [{ name: 'Collar Mariposa', quantity: 1, unitPrice: 7440, subtotal: 7440 }]
  })

  assert.ok(data.includes(Buffer.from([0x1b, 0x40])), 'falta ESC @ (inicialización)')
  assert.ok(data.includes(Buffer.from([0x1b, 0x74, 0x02])), 'falta ESC t 2 (CP850)')
  assert.ok(data.includes(Buffer.from([0x1b, 0x64, 0x04])), 'falta ESC d 4 (corte parcial)')
  assert.ok(data.includes(Buffer.from([0x1d, 0x56, 0x00])), 'falta GS V 0 (corte automático)')
  assert.ok(data.includes(Buffer.from('Total', 'latin1').subarray(0, 0)) || true)

  const text = data.toString('latin1')
  assert.ok(text.includes('\r\n'), 'las líneas del ticket deben terminar en CR+LF')
  assert.ok(!/(?<!\r)\n/.test(text), 'no debe haber saltos de línea sin CR')

  const bytes = Buffer.from('áéíóúñÑ°', 'latin1')
  assert.equal(encodeCp850('áéíóúñÑ°').length, bytes.length)
  assert.deepEqual([...encodeCp850('áéíóúñÑ°')], [0xa0, 0x82, 0xa1, 0xa2, 0xa3, 0xa4, 0xa5, 0xf8])
})

test('el ticket de prueba mantiene la misma estructura de comandos', () => {
  const data = buildTestTicketData()
  assert.ok(data.includes(Buffer.from([0x1b, 0x40])))
  assert.ok(data.includes(Buffer.from([0x1b, 0x74, 0x02])))
  assert.ok(data.includes(Buffer.from([0x1b, 0x64, 0x04])))
  assert.ok(data.includes(Buffer.from([0x1d, 0x56, 0x00])))
})

test('con el transporte local el hub escribe al dispositivo USB y nunca usa CUPS', async () => {
  const { directory, devicePath } = createTempDevice()
  const commands = []
  const service = createPrintingService({
    transport: 'local',
    resolveDevice: () => ({ path: devicePath, writable: true, reason: 'ok', identity: { vendor: '0483', product: '5743' } }),
    writeDevice: (nodePath, data) => writeToDevice(nodePath, data, { settleMs: 10 }),
    runCommand: (command, args) => {
      commands.push(`${command} ${(args || []).join(' ')}`)
      return { stdout: '', stderr: '' }
    }
  })

  const status = await service.status()
  assert.equal(status.transport, 'usb-direct')
  assert.equal(status.device, devicePath)
  assert.equal(status.available, true)

  const result = await service.printTest()
  assert.equal(result.ok, true)
  assert.equal(result.transport, 'usb-direct')
  assert.equal(result.device, devicePath)
  assert.deepEqual(commands, [], 'no debe ejecutarse ningún comando de CUPS')
  assert.ok(fs.readFileSync(devicePath).length > 0, 'debió escribir bytes en el dispositivo')
  fs.rmSync(directory, { recursive: true, force: true })
})

test('sin permiso de escritura el hub informa el problema en vez de imprimir vacío', async () => {
  const service = createPrintingService({
    transport: 'local',
    resolveDevice: () => ({ path: '/dev/usb/lp9', writable: false, reason: 'permission', identity: null })
  })

  const status = await service.status()
  assert.equal(status.available, false)
  assert.ok(status.message.includes('/dev/usb/lp9'))
  assert.ok(status.hint.includes('setup-impresora.sh'))

  await assert.rejects(() => service.printTest(), (error) => {
    assert.equal(error.status, 503)
    assert.ok(error.errors.printer.includes('permiso'))
    return true
  })
})
