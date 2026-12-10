'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createPrintingService, detectUsbDevice, writeToDevice } = require('../src/printing')

function createFakeSysfs({ vendor = '0483', product = '5743', driverBound = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'eroika-sysfs-'))
  const devicePath = path.join(root, '3-1.1')
  fs.mkdirSync(devicePath)
  fs.writeFileSync(path.join(devicePath, 'idVendor'), `${vendor}\n`)
  fs.writeFileSync(path.join(devicePath, 'idProduct'), `${product}\n`)
  fs.writeFileSync(path.join(devicePath, 'busnum'), '003\n')
  fs.writeFileSync(path.join(devicePath, 'devnum'), '084\n')

  const interfacePath = path.join(root, '3-1.1:1.0')
  fs.mkdirSync(interfacePath)
  if (driverBound) {
    fs.symlinkSync('/sys/bus/usb/drivers/usblp', path.join(interfacePath, 'driver'))
  }
  return root
}

function createFakeStore(sales = []) {
  return {
    getState: () => ({
      sales,
      products: [],
      cashSessions: [],
      cashMovements: []
    })
  }
}

test('detecta la impresora enumerada aunque el kernel no le haya asignado el puerto lpN', () => {
  const root = createFakeSysfs({ driverBound: false })
  const state = detectUsbDevice('0483', '5743', { devicesRoot: root })

  assert.equal(state.present, true)
  assert.equal(state.name, '3-1.1')
  assert.equal(state.node, '/dev/bus/usb/003/084')
  assert.equal(state.driverBound, false)
  fs.rmSync(root, { recursive: true, force: true })
})

test('detecta el driver usblp enlazado cuando la impresora está sana', () => {
  const root = createFakeSysfs({ driverBound: true })
  const state = detectUsbDevice('0483', '5743', { devicesRoot: root })

  assert.equal(state.present, true)
  assert.equal(state.driverBound, true)
  fs.rmSync(root, { recursive: true, force: true })
})

test('el hub reconecta solo cuando la impresora vuelve y no duplica la venta', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'eroika-print-'))
  const devicePath = path.join(directory, 'lp-test')
  fs.writeFileSync(devicePath, '')
  const sales = [{ id: 'R-000001', receiptNumber: 'R-000001', total: 1000, items: [] }]
  let attempts = 0
  let lecturas = 0
  const service = createPrintingService({
    transport: 'local',
    reconnectMs: 2000,
    reconnectPollMs: 20,
    resolveSale: async () => {
      lecturas += 1
      return sales[0]
    },
    resolveDevice: () => {
      attempts += 1
      if (attempts < 3) return { path: null, writable: false, reason: 'not-found', identity: null, nodes: [] }
      return { path: devicePath, writable: true, reason: 'ok', identity: { vendor: '0483', product: '5743' } }
    },
    detectUsbDevice: () => ({ present: true, name: '3-1.1', driverBound: false, node: '/dev/bus/usb/003/084' }),
    writeDevice: (nodePath, data) => writeToDevice(nodePath, data, { settleMs: 10 })
  })

  const result = await service.printSale('R-000001', { saleId: 'R-000001', accessToken: 'jwt-de-prueba' })

  assert.equal(result.ok, true)
  assert.equal(result.transport, 'usb-direct')
  assert.equal(result.device, devicePath)
  assert.ok(fs.readFileSync(devicePath).length > 0, 'debió escribir el ticket en el nodo recuperado')
  assert.equal(lecturas, 1, 'la venta se resuelve en Supabase y no se vuelve a registrar')
  fs.rmSync(directory, { recursive: true, force: true })
})

test('con la impresora apagada el error es claro y la venta sigue registrada', async () => {
  const sales = [{ id: 'R-000002', receiptNumber: 'R-000002', total: 1000, items: [] }]
  let lecturas = 0
  const service = createPrintingService({
    transport: 'local',
    reconnectMs: 120,
    reconnectPollMs: 20,
    resolveSale: async () => {
      lecturas += 1
      return sales[0]
    },
    resolveDevice: () => ({ path: null, writable: false, reason: 'not-found', identity: null, nodes: [] }),
    detectUsbDevice: () => ({ present: false, reason: 'not-found' })
  })

  await assert.rejects(() => service.printSale('R-000002', { saleId: 'R-000002', accessToken: 'jwt-de-prueba' }), (error) => {
    assert.equal(error.status, 503)
    assert.ok(error.errors.printer.includes('apagada o desconectada'))
    assert.ok(error.errors.printer.includes('reimprimir el ticket sin duplicarla'))
    return true
  })
  assert.equal(lecturas, 1, 'la venta queda registrada en Supabase aunque el ticket no salga')
})

test('la reconexión espera de forma acotada y no deja la request colgada', async () => {
  const service = createPrintingService({
    transport: 'local',
    reconnectMs: 150,
    reconnectPollMs: 20,
    resolveDevice: () => ({ path: null, writable: false, reason: 'not-found', identity: null, nodes: [] }),
    detectUsbDevice: () => ({ present: true, name: '3-1.1', driverBound: false, node: '/dev/bus/usb/003/084' })
  })

  const startedAt = Date.now()
  await assert.rejects(() => service.printTest())
  const elapsed = Date.now() - startedAt

  assert.ok(elapsed < 2000, `la reconexión tardó ${elapsed} ms y debería ser acotada`)
})

test('el estado degradado se informa con un mensaje accionable', async () => {
  const service = createPrintingService({
    transport: 'local',
    resolveDevice: () => ({ path: null, writable: false, reason: 'not-found', identity: null, nodes: [] }),
    detectUsbDevice: () => ({ present: true, name: '3-1.1', driverBound: false, node: '/dev/bus/usb/003/084' })
  })

  const status = await service.status()

  assert.equal(status.available, false)
  assert.equal(status.degraded, true)
  assert.equal(status.transport, 'usb-direct')
  assert.ok(status.message.includes('/dev/usb/lpN'))
  assert.ok(status.hint.includes('Desenchufá y volvé a enchufar'))
  assert.ok(status.hint.includes('sin duplicarla'))
})

test('si la impresora está apagada el estado no la marca como degradada', async () => {
  const service = createPrintingService({
    transport: 'local',
    resolveDevice: () => ({ path: null, writable: false, reason: 'not-found', identity: null, nodes: [] }),
    detectUsbDevice: () => ({ present: false, reason: 'not-found' })
  })

  const status = await service.status()

  assert.equal(status.available, false)
  assert.equal(status.degraded, false)
  assert.ok(status.message.includes('apagada o desconectada'))
  assert.ok(status.hint.includes('Encendé la impresora'))
})

test('un nodo que desaparece durante la escritura se reintenta en el nodo nuevo', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'eroika-print-'))
  const firstPath = path.join(directory, 'lp-old')
  const secondPath = path.join(directory, 'lp-new')
  fs.writeFileSync(firstPath, '')
  fs.writeFileSync(secondPath, '')
  const written = []
  let attempt = 0
  const service = createPrintingService({
    transport: 'local',
    reconnectMs: 1000,
    reconnectPollMs: 20,
    resolveDevice: () => {
      attempt += 1
      if (attempt === 1) return { path: firstPath, writable: true, reason: 'ok', identity: { vendor: '0483', product: '5743' } }
      return { path: secondPath, writable: true, reason: 'ok', identity: { vendor: '0483', product: '5743' } }
    },
    detectUsbDevice: () => ({ present: true, name: '3-1.1', driverBound: true, node: '/dev/bus/usb/003/084' }),
    writeDevice: (nodePath, data) => {
      written.push(nodePath)
      if (written.length === 1) {
        const error = new Error('dispositivo desconectado')
        error.code = 'ENOENT'
        throw error
      }
      fs.writeFileSync(nodePath, data)
    }
  })

  const result = await service.printTest()

  assert.equal(result.ok, true)
  assert.equal(result.device, secondPath)
  assert.equal(result.recovered, true)
  assert.deepEqual(written, [firstPath, secondPath])
  fs.rmSync(directory, { recursive: true, force: true })
})

test('un error de escritura que no es ENOENT no reimprime el ticket solo', async () => {
  let writes = 0
  const service = createPrintingService({
    transport: 'local',
    reconnectMs: 200,
    reconnectPollMs: 20,
    resolveDevice: () => ({ path: '/dev/usb/lp0', writable: true, reason: 'ok', identity: { vendor: '0483', product: '5743' } }),
    detectUsbDevice: () => ({ present: true, name: '3-1.1', driverBound: true, node: '/dev/bus/usb/003/084' }),
    writeDevice: () => {
      writes += 1
      const error = new Error('no aceptó los datos')
      error.code = 'EIO'
      throw error
    }
  })

  await assert.rejects(() => service.printTest(), (error) => {
    assert.equal(error.status, 503)
    assert.ok(error.errors.printer.includes('No se pudo escribir'))
    return true
  })
  assert.equal(writes, 1, 'no debe reescribir un ticket que pudo salir a medias')
})

test('con la impresora degradada no se cae a CUPS: el error explica el problema real', async () => {
  const commands = []
  const service = createPrintingService({
    transport: 'auto',
    reconnectMs: 100,
    reconnectPollMs: 20,
    resolveDevice: () => ({ path: null, writable: false, reason: 'not-found', identity: null, nodes: [] }),
    detectUsbDevice: () => ({ present: true, name: '3-1.1', driverBound: false, node: '/dev/bus/usb/003/084' }),
    runCommand: (command, args) => {
      commands.push(`${command} ${(args || []).join(' ')}`)
      return { stdout: '', stderr: '' }
    }
  })

  await assert.rejects(() => service.printTest(), (error) => {
    assert.equal(error.status, 503)
    assert.ok(error.errors.printer.includes('/dev/usb/lpN'))
    assert.ok(error.errors.printer.includes('sin duplicarla'))
    return true
  })
  assert.deepEqual(commands, [], 'no debe ejecutarse ningún comando de CUPS')
})
