'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { JsonStore, SESSION_DURATION_MS } = require('../src/db')
const { createHubService } = require('../src/service')
const {
  TICKET_WIDTH,
  buildThermalTicketData,
  buildThermalTicketText,
  createPrintingService,
  encodeCp850
} = require('../src/printing')

function createTestContext() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'eroika-hub-'))
  const store = new JsonStore(path.join(directory, 'demo-db.json')).init()
  const service = createHubService(store)
  return { store, service, directory }
}

test('mantiene el catálogo canónico de EROika', () => {
  const { service, directory } = createTestContext()
  const products = service.listProducts()
  assert.equal(products.length, 6)
  assert.deepEqual(products.map((product) => product.sku), ['ERK-001', 'ERK-002', 'ERK-003', 'ERK-004', 'ERK-005', 'ERK-006'])
  assert.equal(products[0].name, 'Collar Mariposa Cristal Zirconia')
  assert.equal(products[0].price, 12400)
  assert.equal(products[0].cost, 5000)
  assert.equal(products[0].stock, 28)
  assert.equal(products[0].minStock, 5)
  assert.equal(products[2].name, 'Cartera Elegante Cuero Texturizado')
  assert.equal(products[4].stock, 4)
  assert.equal(products[4].minStock, 6)
  fs.rmSync(directory, { recursive: true, force: true })
})

test('la caja registra el operario y la sucursal donde opera', () => {
  const { service, directory } = createTestContext()
  const summary = service.openCashSession({ cashier: 'Sofía M.', initialBalance: 0, branch: 2 })

  assert.equal(summary.session.cashier, 'Sofía M.')
  assert.equal(summary.session.branch, 2)
  assert.equal(summary.session.operatorId, 1)

  const operators = service.operators()
  assert.equal(operators.find((operator) => operator.id === 1).branch, 2)
  fs.rmSync(directory, { recursive: true, force: true })
})

test('la venta hereda la sucursal de la caja abierta', () => {
  const { service, directory } = createTestContext()
  service.openCashSession({ cashier: 'Lucía R.', initialBalance: 0, branch: 2 })
  const result = service.createSale({
    client: 'Cliente Sucursal 2',
    paymentMethod: 'efectivo',
    saleType: 'retail',
    items: [{ productId: 1, quantity: 1 }]
  })

  assert.equal(result.sale.branch, 2)
  fs.rmSync(directory, { recursive: true, force: true })
})

test('una venta descuenta stock y genera ticket, inventario y caja', () => {
  const { service, directory } = createTestContext()
  service.openCashSession({ cashier: 'Sofía M.', initialBalance: 10000 })
  const result = service.createSale({
    sessionId: 'CS-0001',
    cashier: 'Sofía M.',
    client: 'Cliente Demo',
    paymentMethod: 'efectivo',
    saleType: 'retail',
    items: [{ productId: 1, quantity: 2, discountPercent: 10 }]
  })

  assert.equal(result.sale.total, 22320)
  assert.equal(result.sale.saleType, 'retail')
  assert.equal(result.sale.saleTypeLabel, 'Cobro por Menor')
  assert.equal(result.sale.itemsCount, 2)
  assert.equal(result.sale.paymentMethodLabel, 'Efectivo')
  assert.equal(service.getProduct(1).stock, 26)
  assert.equal(service.listSales().length, 8)
  assert.equal(service.inventoryMovements().length, 1)
  assert.equal(service.inventoryMovements()[0].type, 'sale_out')
  assert.equal(service.listCashMovements({ sessionId: 'CS-0001' }).length, 1)
  fs.rmSync(directory, { recursive: true, force: true })
})

test('el cobro por mayor usa el precio mayorista del catalogo', () => {
  const { service, directory } = createTestContext()
  service.openCashSession({ cashier: 'Sofía M.', initialBalance: 0 })
  const result = service.createSale({
    client: 'Cliente Mayorista',
    paymentMethod: 'efectivo',
    saleType: 'wholesale',
    items: [{ productId: 1, quantity: 2, discountPercent: 10 }]
  })

  assert.equal(result.sale.saleType, 'wholesale')
  assert.equal(result.sale.saleTypeLabel, 'Cobro por Mayor')
  assert.equal(result.sale.items[0].unitPrice, 7440)
  assert.equal(result.sale.subtotal, 14880)
  assert.equal(result.sale.discountTotal, 1488)
  assert.equal(result.sale.total, 13392)
  fs.rmSync(directory, { recursive: true, force: true })
})

test('exige elegir el tipo de cobro en cada venta', () => {
  const { service, directory } = createTestContext()
  service.openCashSession({ cashier: 'Sofía M.', initialBalance: 0 })
  assert.throws(() => service.createSale({
    client: 'Cliente Demo',
    paymentMethod: 'efectivo',
    items: [{ productId: 1, quantity: 1 }]
  }), (error) => error.status === 400 && /menor o por mayor/i.test(error.errors.saleType))
  fs.rmSync(directory, { recursive: true, force: true })
})

test('el catalogo expone precio minorista y mayorista', () => {
  const { service, directory } = createTestContext()
  const product = service.getProduct(1)
  assert.equal(product.price, 12400)
  assert.equal(product.wholesalePrice, 7440)
  fs.rmSync(directory, { recursive: true, force: true })
})

test('registra el codigo de barras como identificador del producto', () => {
  const { service, directory } = createTestContext()
  const product = service.createProduct({
    name: 'Collar Escaneado',
    category: 'Bijutería',
    branch: 2,
    barcode: ' 7791234567894 ',
    price: 10000,
    wholesalePrice: 6000,
    cost: 4000,
    stock: 12,
    minStock: 3
  })

  assert.equal(product.barcode, '7791234567894')
  assert.equal(product.branch, 2)
  assert.equal(service.getProduct(product.id).barcode, '7791234567894')
  assert.equal(service.findByBarcode('7791234567894').id, product.id)
  assert.equal(service.getProduct('7791234567894').id, product.id)
  fs.rmSync(directory, { recursive: true, force: true })
})

test('el codigo de barras es obligatorio para registrar y editar productos', () => {
  const { service, directory } = createTestContext()

  assert.throws(() => service.createProduct({
    name: 'Producto sin codigo',
    category: 'Bazar',
    price: 1000,
    cost: 500,
    stock: 2,
    minStock: 1
  }), (error) => error.status === 400 && /código de barras es obligatorio/i.test(error.errors.barcode))

  assert.throws(() => service.createProduct({
    name: 'Producto con codigo corto',
    category: 'Bazar',
    barcode: '12',
    price: 1000,
    cost: 500,
    stock: 2,
    minStock: 1
  }), (error) => error.status === 400 && /formato válido/i.test(error.errors.barcode))

  assert.throws(() => service.updateProduct(1, { barcode: '' }),
    (error) => error.status === 400 && /código de barras es obligatorio/i.test(error.errors.barcode))

  fs.rmSync(directory, { recursive: true, force: true })
})

test('los productos con SKU historico siguen funcionando sin perderlo', () => {
  const { service, directory } = createTestContext()
  const legacy = service.getProduct(1)

  assert.equal(legacy.sku, 'ERK-001')
  assert.equal(service.getProduct('ERK-001').id, legacy.id)
  assert.equal(service.listProducts().some((product) => product.sku === 'ERK-001'), true)

  const updated = service.updateProduct(legacy.id, {
    barcode: '7790001112223',
    name: legacy.name,
    category: legacy.category,
    branch: legacy.branch,
    price: legacy.price,
    cost: legacy.cost,
    stock: legacy.stock,
    minStock: legacy.minStock
  })

  assert.equal(updated.barcode, '7790001112223')
  assert.equal(updated.sku, 'ERK-001')
  assert.equal(service.findByBarcode('7790001112223').id, legacy.id)
  fs.rmSync(directory, { recursive: true, force: true })
})

test('rechaza codigos de barras duplicados', () => {
  const { service, directory } = createTestContext()
  service.createProduct({
    name: 'Producto con codigo',
    category: 'Bazar',
    barcode: '7791234567894',
    price: 1000,
    cost: 500,
    stock: 2,
    minStock: 1
  })

  assert.throws(() => service.createProduct({
    name: 'Otro producto',
    category: 'Bazar',
    barcode: '779-1234567894',
    price: 1000,
    cost: 500,
    stock: 2,
    minStock: 1
  }), (error) => error.status === 400 && /código de barras/i.test(error.errors.barcode))

  assert.throws(() => service.updateProduct(1, { barcode: '7791234567894' }),
    (error) => error.status === 400 && /código de barras/i.test(error.errors.barcode))

  const updated = service.updateProduct(1, { barcode: '7801234567890' })
  assert.equal(updated.barcode, '7801234567890')
  fs.rmSync(directory, { recursive: true, force: true })
})

test('encuentra el producto por codigo de barras', () => {
  const { service, directory } = createTestContext()
  service.createProduct({
    name: 'Producto con codigo',
    category: 'Bazar',
    barcode: '7791234567894',
    price: 1000,
    cost: 500,
    stock: 2,
    minStock: 1
  })

  assert.equal(service.findByCode('7791234567894').name, 'Producto con codigo')
  assert.equal(service.findByCode('779-1234567894').barcode, '7791234567894')
  fs.rmSync(directory, { recursive: true, force: true })
})

test('la clave de idempotencia devuelve la misma venta sin duplicar stock', () => {
  const { service, directory } = createTestContext()
  service.openCashSession({ cashier: 'Sofía M.', initialBalance: 0 })
  const payload = {
    sessionId: 'CS-0001',
    cashier: 'Sofía M.',
    client: 'Cliente Demo',
    paymentMethod: 'tarjeta',
    saleType: 'retail',
    items: [{ productId: 2, quantity: 1, discountPercent: 0 }]
  }
  const first = service.createSale({ ...payload, idempotencyKey: 'venta-demo-1' })
  const second = service.createSale({ ...payload, idempotencyKey: 'venta-demo-1' })

  assert.equal(second.duplicate, true)
  assert.equal(second.sale.id, first.sale.id)
  assert.equal(service.getProduct(2).stock, 44)
  assert.equal(service.inventoryMovements().length, 1)
  assert.equal(service.listCashMovements().length, 1)
  fs.rmSync(directory, { recursive: true, force: true })
})

test('rechaza una venta sin stock suficiente', () => {
  const { service, directory } = createTestContext()
  service.openCashSession({ cashier: 'Sofía M.', initialBalance: 0 })
  assert.throws(() => service.createSale({
    client: 'Cliente Demo',
    paymentMethod: 'efectivo',
    saleType: 'retail',
    items: [{ productId: 5, quantity: 5 }]
  }), (error) => error.status === 400 && /stock suficiente/i.test(error.errors.items))
  assert.equal(service.getProduct(5).stock, 4)
  fs.rmSync(directory, { recursive: true, force: true })
})

test('la caja expira a las tres horas y bloquea nuevas ventas', () => {
  const { service, store, directory } = createTestContext()
  const opened = service.openCashSession({ cashier: 'Sofía M.', initialBalance: 0 })
  assert.equal(new Date(opened.session.expiresAt).getTime() - new Date(opened.session.openedAt).getTime(), SESSION_DURATION_MS)
  assert.equal(SESSION_DURATION_MS, 3 * 60 * 60 * 1000)

  store.transact((state) => {
    state.cashSessions[0].expiresAt = new Date(Date.now() - 1000).toISOString()
  })

  assert.throws(() => service.createSale({
    client: 'Cliente Demo',
    paymentMethod: 'efectivo',
    items: [{ productId: 1, quantity: 1 }]
  }), (error) => error.status === 409 && Boolean(error.errors.session))

  const state = store.getState()
  assert.equal(state.cashSessions[0].status, 'closed')
  assert.equal(state.cashSessions[0].closedReason, 'timeout')
  assert.equal(service.getCashSession().session, null)
  fs.rmSync(directory, { recursive: true, force: true })
})

test('genera un ticket térmico de 80 mm codificado en CP850', () => {
  const sale = {
    id: 'T-849116',
    receiptNumber: 'T-849116',
    createdAt: '2026-11-18T14:30:00.000Z',
    client: 'Cliente Térmico',
    paymentMethod: 'efectivo',
    paymentLabel: 'Efectivo',
    branch: 2,
    saleType: 'wholesale',
    saleTypeLabel: 'Cobro por Mayor',
    items: [{
      code: '7798123456789',
      name: 'Auriculares Bluetooth TWS Pro',
      quantity: 2,
      unitPrice: 45900,
      discountPercent: 10,
      gross: 91800,
      discountAmount: 9180,
      subtotal: 82620
    }],
    subtotal: 91800,
    discountTotal: 9180,
    total: 82620
  }

  const text = buildThermalTicketText(sale)
  assert.match(text, /T-849116/)
  assert.match(text, /Cliente Térmico/)
  assert.match(text, /Cobro por Mayor/)
  assert.match(text, /Local 2/)
  assert.match(text, /Dir: Calle Tomas Guido 576 - Local 2/)
  assert.match(text, /TOTAL/)
  assert.ok(text.split('\n').every((line) => Array.from(line).length <= TICKET_WIDTH))
  assert.deepEqual(encodeCp850('á'), Buffer.from([0xa0]))

  const data = buildThermalTicketData(sale)
  assert.ok(data.includes(Buffer.from([0x1b, 0x40])))
  assert.ok(data.includes(Buffer.from([0x1d, 0x56, 0x00])))
  assert.ok(data.includes(Buffer.from('ERoika', 'ascii')))
})

test('el ticket imprime la dirección de cada local', () => {
  const sale = {
    id: 'T-849117',
    receiptNumber: 'T-849117',
    createdAt: '2026-11-18T14:30:00.000Z',
    client: 'Cliente Direcciones',
    paymentMethod: 'efectivo',
    branch: 1,
    items: []
  }

  const text = buildThermalTicketText(sale)
  assert.match(text, /Dir: Calle Tucumán - Local 1/)
  assert.doesNotMatch(text, /Tomas Guido/)
})

test('imprime directo al USB local sin pasar por CUPS', async () => {
  const { store, directory } = createTestContext()
  const writes = []
  const printingService = createPrintingService({
    store,
    transport: 'local',
    resolveDevice: () => ({ path: '/dev/usb/lp0', writable: true, identity: { vendor: '0483', product: '5743' } }),
    writeDevice: (devicePath, data) => writes.push({ devicePath, data })
  })

  const result = await printingService.printTest()

  assert.equal(result.ok, true)
  assert.equal(result.transport, 'usb-direct')
  assert.equal(result.device, '/dev/usb/lp0')
  assert.ok(result.latencyMs >= 0)
  assert.equal(writes.length, 1)
  assert.equal(writes[0].devicePath, '/dev/usb/lp0')
  assert.ok(writes[0].data.includes(Buffer.from('PRUEBA DE IMPRESION', 'ascii')))
  fs.rmSync(directory, { recursive: true, force: true })
})

test('informa permiso denegado cuando el nodo USB no es escribible', async () => {
  const { store, directory } = createTestContext()
  const printingService = createPrintingService({
    store,
    transport: 'local',
    resolveDevice: () => ({ path: '/dev/usb/lp0', writable: false, identity: { vendor: '0483', product: '5743' } }),
    writeDevice: () => {
      throw new Error('no debería escribir')
    }
  })

  await assert.rejects(
    printingService.printTest(),
    (error) => error.status === 503 && /permiso de escritura/i.test(error.errors.printer)
  )
  fs.rmSync(directory, { recursive: true, force: true })
})

test('envía el ticket ESC/POS a la impresora configurada', async () => {
  const { store, directory } = createTestContext()
  const calls = []
  const printingService = createPrintingService({
    store,
    transport: 'cups',
    waitForPrint: false,
    printerName: 'POS-80C',
    resolveSale: async () => ({
      id: 'T-849102',
      receiptNumber: 'T-849102',
      branch: 1,
      total: 7440,
      items: [{ name: 'Collar Mariposa', quantity: 1, unitPrice: 7440, subtotal: 7440 }]
    }),
    runCommand: async (command, args, input) => {
      calls.push({ command, args, input })
      return { stdout: 'request id is POS-80C-1 (1 file(s))', stderr: '' }
    }
  })

  const result = await printingService.printSale('T-849102', { saleId: 'T-849102', accessToken: 'jwt-de-prueba' })
  assert.equal(result.ok, true)
  assert.equal(result.printer, 'POS-80C')
  assert.equal(result.jobId, 'POS-80C-1')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].command, 'lp')
  assert.deepEqual(calls[0].args, ['-d', 'POS-80C', '-o', 'raw', '-t', 'Remito-T-849102', '-'])
  assert.ok(calls[0].input.includes(Buffer.from([0x1b, 0x40])))
  fs.rmSync(directory, { recursive: true, force: true })
})

test('rechaza reimprimir un comprobante inexistente', async () => {
  const { store, directory } = createTestContext()
  const printingService = createPrintingService({
    store,
    printerName: 'POS-80C',
    runCommand: async () => ({ stdout: '', stderr: '' })
  })

  await assert.rejects(
    printingService.printSale('T-000000'),
    (error) => error.status === 404 && Boolean(error.errors.receiptNumber)
  )
  fs.rmSync(directory, { recursive: true, force: true })
})
