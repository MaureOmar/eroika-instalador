'use strict'

// Estas pruebas cubren el modo demo del hub (API local sobre demo-db.json).
// El punto de venta no usa esas rutas: se habilitan solo para verificarlas.
process.env.EROIKA_DEMO_API = '1'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { JsonStore, SESSION_DURATION_MS } = require('../src/db')
const { createHubService } = require('../src/service')
const { createServer } = require('../src/server')

const THREE_HOURS_MS = 3 * 60 * 60 * 1000

function createContext() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'eroika-caja-'))
  const filePath = path.join(directory, 'db.json')
  const store = new JsonStore(filePath).init()
  const service = createHubService(store)
  return { directory, filePath, store, service }
}

function openBox(service, overrides = {}) {
  return service.openCashSession({
    cashier: 'Sofía M.',
    branch: 1,
    initialBalance: 5000,
    ...overrides
  })
}

function sell(service, overrides = {}) {
  return service.createSale({
    client: 'Cliente Test',
    paymentMethod: 'efectivo',
    saleType: 'retail',
    items: [{ productId: 1, quantity: 1, discountPercent: 0 }],
    ...overrides
  })
}

function expireSessionOnDisk(filePath, sessionId) {
  const state = JSON.parse(fs.readFileSync(filePath, 'utf8'))
  const target = state.cashSessions.find((session) => session.id === sessionId)
  target.openedAt = new Date(Date.now() - THREE_HOURS_MS - 1000).toISOString()
  target.expiresAt = new Date(Date.now() - 1000).toISOString()
  fs.writeFileSync(filePath, JSON.stringify(state, null, 2))
}

test('la apertura persiste operario, sucursal, monto inicial y vencimiento de 3 horas', () => {
  const { directory, service } = createContext()
  const summary = openBox(service, { cashier: 'Sofía M.', branch: 2, initialBalance: 12500 })

  assert.equal(summary.session.cashier, 'Sofía M.')
  assert.equal(summary.session.branch, 2)
  assert.equal(summary.session.initialBalance, 12500)
  assert.equal(summary.session.status, 'open')
  assert.ok(summary.session.openedAt)
  assert.ok(summary.session.expiresAt)
  assert.equal(
    new Date(summary.session.expiresAt).getTime() - new Date(summary.session.openedAt).getTime(),
    THREE_HOURS_MS
  )
  assert.equal(SESSION_DURATION_MS, THREE_HOURS_MS)
  assert.equal(summary.policy.durationMs, THREE_HOURS_MS)
  fs.rmSync(directory, { recursive: true, force: true })
})

test('registrar una venta no cierra la caja: la segunda venta funciona sin reabrir', () => {
  const { directory, service } = createContext()
  openBox(service)

  const first = sell(service)
  assert.equal(first.sale.sessionId, service.getCashSession().session.id)

  const summary = service.getCashSession()
  assert.ok(summary.session, 'la caja debe seguir abierta después de la primera venta')
  assert.equal(summary.session.status, 'open')

  const second = sell(service, { client: 'Segundo cliente' })
  assert.equal(second.sale.sessionId, summary.session.id)
  assert.equal(service.getCashSession().cantidadVentas, 2)
  fs.rmSync(directory, { recursive: true, force: true })
})

test('10 ventas consecutivas mantienen la misma caja abierta', () => {
  const { directory, service } = createContext()
  const opened = openBox(service)

  for (let index = 1; index <= 10; index += 1) {
    const result = sell(service, { client: `Cliente ${index}` })
    assert.equal(result.sale.sessionId, opened.session.id)
  }

  const summary = service.getCashSession()
  assert.equal(summary.session.id, opened.session.id)
  assert.equal(summary.session.status, 'open')
  assert.equal(summary.cantidadVentas, 10)
  assert.equal(summary.session.cashier, 'Sofía M.')
  assert.equal(summary.session.branch, 1)
  assert.equal(summary.session.initialBalance, 5000)
  fs.rmSync(directory, { recursive: true, force: true })
})

test('las ventas no modifican el saldo inicial ni la sucursal', () => {
  const { directory, service } = createContext()
  openBox(service, { initialBalance: 7500, branch: 2 })

  sell(service)
  sell(service)

  const summary = service.getCashSession()
  assert.equal(summary.session.initialBalance, 7500)
  assert.equal(summary.session.branch, 2)
  assert.equal(summary.ingresos.ventas, summary.saldoTotal - 7500)
  fs.rmSync(directory, { recursive: true, force: true })
})

test('recargar el proceso recupera la sesión persistida', () => {
  const { directory, filePath, service } = createContext()
  const opened = openBox(service, { cashier: 'Lucía R.', branch: 2, initialBalance: 3000 })
  sell(service)

  const reloadedStore = new JsonStore(filePath).init()
  const reloadedService = createHubService(reloadedStore)
  const summary = reloadedService.getCashSession()

  assert.ok(summary.session, 'la sesión debe recuperarse después de recargar')
  assert.equal(summary.session.id, opened.session.id)
  assert.equal(summary.session.cashier, 'Lucía R.')
  assert.equal(summary.session.branch, 2)
  assert.equal(summary.session.initialBalance, 3000)
  assert.equal(summary.session.status, 'open')
  assert.equal(summary.cantidadVentas, 1)

  const afterReload = sell(reloadedService, { client: 'Venta post recarga' })
  assert.equal(afterReload.sale.sessionId, opened.session.id)
  fs.rmSync(directory, { recursive: true, force: true })
})

test('una caja vencida no permite cobrar y exige una apertura nueva', () => {
  const { directory, filePath, service } = createContext()
  const opened = openBox(service)
  sell(service)

  expireSessionOnDisk(filePath, opened.session.id)

  const reloadedStore = new JsonStore(filePath).init()
  const reloadedService = createHubService(reloadedStore)

  const summary = reloadedService.getCashSession()
  assert.equal(summary.session, null, 'la caja vencida no debe seguir abierta')

  assert.throws(() => sell(reloadedService), (error) => {
    assert.equal(error.status, 409)
    assert.match(error.errors.session, /venció/)
    return true
  })

  const fresh = openBox(reloadedService, { cashier: 'Nuevo cajero' })
  assert.ok(fresh.session)
  assert.notEqual(fresh.session.id, opened.session.id)
  const sale = sell(reloadedService)
  assert.equal(sale.sale.sessionId, fresh.session.id)
  fs.rmSync(directory, { recursive: true, force: true })
})

test('un cierre por vencimiento no cierra una caja que sigue vigente', () => {
  const { directory, service } = createContext()
  openBox(service)

  const result = service.closeCashSession({ reason: 'timeout' })

  assert.equal(result.closed, false)
  assert.equal(result.expired, false)
  assert.equal(service.getCashSession().session.status, 'open')
  assert.doesNotThrow(() => sell(service))
  fs.rmSync(directory, { recursive: true, force: true })
})

test('una sesión guardada sin expiresAt se sana y no se cierra por error', () => {
  const { directory, filePath, service } = createContext()
  const opened = openBox(service)

  const state = JSON.parse(fs.readFileSync(filePath, 'utf8'))
  delete state.cashSessions.find((session) => session.id === opened.session.id).expiresAt
  fs.writeFileSync(filePath, JSON.stringify(state, null, 2))

  const reloadedStore = new JsonStore(filePath).init()
  const reloadedService = createHubService(reloadedStore)
  const summary = reloadedService.getCashSession()

  assert.ok(summary.session)
  assert.ok(summary.session.expiresAt, 'el hub debe completar el vencimiento faltante')
  assert.equal(
    new Date(summary.session.expiresAt).getTime() - new Date(summary.session.openedAt).getTime(),
    THREE_HOURS_MS
  )

  const timeout = reloadedService.closeCashSession({ reason: 'timeout' })
  assert.equal(timeout.closed, false)
  assert.equal(reloadedService.getCashSession().session.status, 'open')
  fs.rmSync(directory, { recursive: true, force: true })
})

test('dos instancias sobre el mismo archivo no se pisan la sesión activa', () => {
  const { directory, filePath } = createContext()
  const storeA = new JsonStore(filePath).init()
  const serviceA = createHubService(storeA)
  const storeB = new JsonStore(filePath).init()
  const serviceB = createHubService(storeB)

  const opened = openBox(serviceA)
  assert.equal(opened.session.status, 'open')

  serviceB.createCashMovement({
    type: 'income',
    amount: 1000,
    description: 'Movimiento de la otra instancia'
  })

  const state = JSON.parse(fs.readFileSync(filePath, 'utf8'))
  const persisted = state.cashSessions.find((session) => session.id === opened.session.id)
  assert.ok(persisted, 'la sesión no puede desaparecer del archivo')
  assert.equal(persisted.status, 'open')
  assert.equal(serviceA.getCashSession().session.id, opened.session.id)
  fs.rmSync(directory, { recursive: true, force: true })
})

test('imprimir un remito no cierra la caja', async () => {
  const { directory, store, service } = createContext()
  const printed = []
  const printingService = {
    status: async () => ({ printer: 'POS-80C', available: true, transport: 'usb-direct', device: '/dev/usb/lp1' }),
    printSale: async (receiptNumber) => {
      printed.push(receiptNumber)
      return { ok: true, receiptNumber, latencyMs: 400 }
    },
    printTest: async () => ({ ok: true }),
    printDiagnostic: async () => ({ ok: true })
  }
  const server = createServer({ store, printingService })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const baseUrl = `http://127.0.0.1:${server.address().port}`

  try {
    await fetch(`${baseUrl}/api/cash/session/open`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cashier: 'Sofía M.', branch: 1, initialBalance: 5000 })
    })

    const saleResponse = await fetch(`${baseUrl}/api/sales`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client: 'Cliente Test',
        paymentMethod: 'efectivo',
        saleType: 'retail',
        items: [{ productId: 1, quantity: 1 }]
      })
    })
    const salePayload = await saleResponse.json()
    assert.equal(saleResponse.status, 201)

    const printResponse = await fetch(`${baseUrl}/api/printing/tickets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ receiptNumber: salePayload.sale.receiptNumber })
    })
    assert.equal(printResponse.status, 201)
    assert.deepEqual(printed, [salePayload.sale.receiptNumber])

    const sessionResponse = await fetch(`${baseUrl}/api/cash/session`)
    const summary = await sessionResponse.json()
    assert.ok(summary.session, 'imprimir no puede cerrar la caja')
    assert.equal(summary.session.status, 'open')
    assert.equal(summary.cantidadVentas, 1)
  } finally {
    await new Promise((resolve) => server.close(resolve))
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('acepta el saldo inicial escrito en formato argentino (18.000 = 18000)', () => {
  const { directory, service } = createContext()
  const summary = openBox(service, { initialBalance: '18.000' })
  assert.equal(summary.session.initialBalance, 18000)
  assert.equal(summary.session.openingBalance, 18000)
  fs.rmSync(directory, { recursive: true, force: true })
})

test('acepta el saldo inicial escrito con coma decimal (18,50 = 18.5)', () => {
  const { directory, service } = createContext()
  const summary = openBox(service, { initialBalance: '18,50' })
  assert.equal(summary.session.initialBalance, 18.5)
  fs.rmSync(directory, { recursive: true, force: true })
})

test('una venta sin caja abierta pide la apertura obligatoria', () => {
  const { directory, service } = createContext()

  assert.throws(() => sell(service), (error) => {
    assert.equal(error.status, 400)
    assert.match(error.errors.session, /No hay una caja abierta/)
    return true
  })
  fs.rmSync(directory, { recursive: true, force: true })
})

test('el cierre manual deja la caja cerrada y permite abrir otra', () => {
  const { directory, service } = createContext()
  const opened = openBox(service)
  sell(service)

  const closed = service.closeCashSession({ reason: 'manual' })
  assert.equal(closed.closed, true)
  assert.equal(closed.session.status, 'closed')
  assert.equal(closed.session.closedReason, 'manual')
  assert.equal(service.getCashSession().session, null)

  const next = openBox(service, { cashier: 'Otro cajero' })
  assert.notEqual(next.session.id, opened.session.id)
  assert.doesNotThrow(() => sell(service))
  fs.rmSync(directory, { recursive: true, force: true })
})
