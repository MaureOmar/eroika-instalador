'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')

const SESSION_DURATION_MS = 3 * 60 * 60 * 1000
const WHOLESALE_PRICE_RATIO = 0.6

const PRODUCT_SEED = [
  { id: 1, sku: 'ERK-001', name: 'Collar Mariposa Cristal Zirconia', category: 'Collares', price: 12400, wholesalePrice: 7440, cost: 5000, stock: 28, minStock: 5 },
  { id: 2, sku: 'ERK-002', name: 'Aretes Colgantes Alas de Ángel', category: 'Aretes', price: 8900, wholesalePrice: 5340, cost: 3200, stock: 45, minStock: 10 },
  { id: 3, sku: 'ERK-003', name: 'Cartera Elegante Cuero Texturizado', category: 'Carteras', price: 38500, wholesalePrice: 23100, cost: 16000, stock: 8, minStock: 3 },
  { id: 4, sku: 'ERK-004', name: 'Pulsera Eslabones Acero Rosé', category: 'Pulseras', price: 9500, wholesalePrice: 5700, cost: 3800, stock: 34, minStock: 8 },
  { id: 5, sku: 'ERK-005', name: 'Anillo Ajustable Mariposa Esmaltada', category: 'Anillos', price: 6200, wholesalePrice: 3720, cost: 2100, stock: 4, minStock: 6 },
  { id: 6, sku: 'ERK-006', name: 'Pañuelo de Seda Estampado Botánico', category: 'Pañuelos', price: 14500, wholesalePrice: 8700, cost: 5500, stock: 19, minStock: 5 }
]

const SALES_SEED = [
  { id: 'T-849102', receiptNumber: 'T-849102', ticketNumber: 'T-849102', date: '2026-11-05', total: 47400, itemsCount: 3, paymentMethod: 'Efectivo', paymentMethodLabel: 'Efectivo', cashier: 'Sofía M.' },
  { id: 'T-849103', receiptNumber: 'T-849103', ticketNumber: 'T-849103', date: '2026-11-06', total: 61900, itemsCount: 4, paymentMethod: 'Tarjeta', paymentMethodLabel: 'Tarjeta', cashier: 'Sofía M.' },
  { id: 'T-849104', receiptNumber: 'T-849104', ticketNumber: 'T-849104', date: '2026-11-07', total: 38500, itemsCount: 1, paymentMethod: 'Transferencia', paymentMethodLabel: 'Transferencia', cashier: 'Lucía R.' },
  { id: 'T-849105', receiptNumber: 'T-849105', ticketNumber: 'T-849105', date: '2026-11-08', total: 89300, itemsCount: 6, paymentMethod: 'Transferencia', paymentMethodLabel: 'Transferencia', cashier: 'Lucía R.' },
  { id: 'T-849106', receiptNumber: 'T-849106', ticketNumber: 'T-849106', date: '2026-11-09', total: 54200, itemsCount: 3, paymentMethod: 'Efectivo', paymentMethodLabel: 'Efectivo', cashier: 'Sofía M.' },
  { id: 'T-849107', receiptNumber: 'T-849107', ticketNumber: 'T-849107', date: '2026-11-10', total: 112000, itemsCount: 7, paymentMethod: 'Tarjeta', paymentMethodLabel: 'Tarjeta', cashier: 'Sofía M.' },
  { id: 'T-849108', receiptNumber: 'T-849108', ticketNumber: 'T-849108', date: '2026-11-11', total: 78400, itemsCount: 4, paymentMethod: 'Efectivo', paymentMethodLabel: 'Efectivo', cashier: 'Lucía R.' }
]

const OPERATOR_SEED = [
  { id: 1, name: 'Sofía M.', branch: 1 },
  { id: 2, name: 'Lucía R.', branch: 2 }
]

function clone(value) {
  return JSON.parse(JSON.stringify(value))
}

function resolveWholesalePrice(product = {}) {
  const wholesale = Number(product.wholesalePrice)
  if (Number.isFinite(wholesale) && wholesale > 0) return wholesale
  return Math.round((Number(product.price) || 0) * WHOLESALE_PRICE_RATIO)
}

function normalizeProducts(products = []) {
  return products.map((product) => ({
    ...product,
    wholesalePrice: resolveWholesalePrice(product),
    barcode: String(product.barcode ?? '').trim().toUpperCase()
  }))
}

function createSeedState() {
  return {
    schemaVersion: 1,
    counters: {
      nextProductId: 7,
      nextReceiptNumber: 849109,
      nextInventoryMovementId: 1,
      nextCashSessionId: 1,
      nextCashMovementId: 1,
      nextOperatorId: 3
    },
    products: PRODUCT_SEED.map(product => ({ ...product })),
    sales: SALES_SEED.map(sale => ({ ...sale, items: [] })),
    inventoryMovements: [],
    cashSessions: [],
    cashMovements: [],
    operators: OPERATOR_SEED.map(operator => ({ ...operator })),
    idempotencyKeys: {}
  }
}

function normalizeCashSessions(sessions = []) {
  return sessions.map((session) => {
    if (!session || typeof session !== 'object') return session
    if (session.status !== 'open') return session
    const expiresAt = new Date(session.expiresAt ?? '').getTime()
    if (Number.isFinite(expiresAt)) return session
    const openedAt = new Date(session.openedAt ?? '').getTime()
    const base = Number.isFinite(openedAt) ? openedAt : Date.now()
    return {
      ...session,
      openedAt: session.openedAt ?? new Date(base).toISOString(),
      expiresAt: new Date(base + SESSION_DURATION_MS).toISOString()
    }
  })
}

function normalizeState(value) {
  const defaults = createSeedState()
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return defaults
  }

  return {
    schemaVersion: Number.isInteger(value.schemaVersion) ? value.schemaVersion : defaults.schemaVersion,
    counters: { ...defaults.counters, ...(value.counters || {}) },
    products: Array.isArray(value.products) ? normalizeProducts(value.products) : defaults.products,
    sales: Array.isArray(value.sales) ? value.sales : defaults.sales,
    inventoryMovements: Array.isArray(value.inventoryMovements) ? value.inventoryMovements : defaults.inventoryMovements,
    cashSessions: Array.isArray(value.cashSessions) ? normalizeCashSessions(value.cashSessions) : defaults.cashSessions,
    cashMovements: Array.isArray(value.cashMovements) ? value.cashMovements : defaults.cashMovements,
    operators: Array.isArray(value.operators) ? value.operators : defaults.operators,
    idempotencyKeys: value.idempotencyKeys && typeof value.idempotencyKeys === 'object' && !Array.isArray(value.idempotencyKeys)
      ? { ...value.idempotencyKeys }
      : {}
  }
}

function inventoryStatus(product) {
  if (product.stock <= 0) return 'out_of_stock'
  if (product.stock <= product.minStock) return 'low_stock'
  return 'in_stock'
}

function serializeProduct(product) {
  return {
    ...product,
    wholesalePrice: resolveWholesalePrice(product),
    inventoryStatus: inventoryStatus(product)
  }
}

function movementDirection(movement) {
  if (movement.direction) return movement.direction
  if (movement.type === 'income' || movement.type === 'entrada') return 'income'
  if (movement.type === 'expense' || movement.type === 'salida') return 'expense'
  return 'income'
}

function calculateCashSummary(state, session) {
  if (!session) {
    return {
      session: null,
      movimientos: [],
      ventas: [],
      ingresos: 0,
      egresos: 0,
      saldoTotal: 0,
      saldoEfectivo: 0,
      porMedioPago: {
        Efectivo: { ingresos: 0, egresos: 0, saldo: 0 },
        Tarjeta: { ingresos: 0, egresos: 0, saldo: 0 },
        Transferencia: { ingresos: 0, egresos: 0, saldo: 0 }
      },
      cantidadVentas: 0
    }
  }

  const movimientos = state.cashMovements.filter(movement => movement.sessionId === session.id)
  const ventas = state.sales.filter(sale => sale.sessionId === session.id)
  const porMedioPago = {
    Efectivo: { ingresos: 0, egress: 0, egresos: 0, saldo: 0 },
    Tarjeta: { ingresos: 0, egresos: 0, saldo: 0 },
    Transferencia: { ingresos: 0, egresos: 0, saldo: 0 }
  }
  let ingresos = 0
  let egresos = 0

  for (const movement of movimientos) {
    const amount = Number(movement.amount) || 0
    const direction = movementDirection(movement)
    const method = movement.paymentMethodLabel || 'Efectivo'
    if (!porMedioPago[method]) {
      porMedioPago[method] = { ingresos: 0, egresos: 0, saldo: 0 }
    }
    if (direction === 'income') {
      ingresos += amount
      porMedioPago[method].ingresos += amount
    } else {
      egresos += amount
      porMedioPago[method].egresos += amount
    }
  }

  const openingBalance = Number(session.openingBalance) || 0
  for (const totals of Object.values(porMedioPago)) {
    totals.saldo = totals.ingresos - totals.egresos
  }

  const efectivo = porMedioPago.Efectivo
  return {
    session: clone(session),
    movimientos: clone(movimientos),
    ventas: clone(ventas),
    ingresos,
    egresos,
    saldoTotal: openingBalance + ingresos - egresos,
    saldoEfectivo: openingBalance + efectivo.ingresos - efectivo.egresos,
    porMedioPago,
    cantidadVentas: ventas.length
  }
}

function isSessionExpired(session, now = new Date()) {
  if (!session) return false
  const expiresTime = new Date(session.expiresAt ?? '').getTime()
  if (!Number.isFinite(expiresTime)) return false
  return expiresTime <= now.getTime()
}

function closeExpiredSessions(state, now = new Date()) {
  let closed = 0
  const nowTime = now.getTime()
  for (const session of state.cashSessions) {
    if (session.status !== 'open') continue
    const expiresTime = new Date(session.expiresAt ?? '').getTime()
    if (!Number.isFinite(expiresTime) || expiresTime > nowTime) continue
    session.status = 'closed'
    session.closedAt = session.expiresAt
    session.closedReason = 'timeout'
    session.autoClosed = true
    session.closingBalance = calculateCashSummary(state, session).saldoTotal
    closed += 1
  }
  return closed
}

class JsonStore {
  constructor(filePath) {
    this.filePath = path.resolve(filePath)
    this.state = createSeedState()
    this.signature = null
  }

  init() {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true })
    if (fs.existsSync(this.filePath)) {
      try {
        const raw = fs.readFileSync(this.filePath, 'utf8')
        this.state = normalizeState(JSON.parse(raw))
      } catch (error) {
        this.state = createSeedState()
        this.writeAtomic(this.state)
        this.readWarning = error.message
      }
      this.signature = this.fileSignature()
      return this
    }
    this.state = createSeedState()
    this.writeAtomic(this.state)
    return this
  }

  fileSignature() {
    try {
      const stats = fs.statSync(this.filePath)
      return `${stats.mtimeMs}:${stats.size}:${stats.ino}`
    } catch {
      return null
    }
  }

  reloadFromDisk() {
    const raw = fs.readFileSync(this.filePath, 'utf8')
    this.state = normalizeState(JSON.parse(raw))
    this.signature = this.fileSignature()
    return this.state
  }

  getState() {
    return clone(this.state)
  }

  transact(mutator) {
    const currentSignature = this.fileSignature()
    if (currentSignature && currentSignature !== this.signature) {
      try {
        this.reloadFromDisk()
      } catch {}
    }
    const draft = clone(this.state)
    const result = mutator(draft)
    this.writeAtomic(draft)
    this.state = draft
    this.signature = this.fileSignature()
    return result
  }

  reset() {
    const seed = createSeedState()
    this.writeAtomic(seed)
    this.state = seed
    this.signature = this.fileSignature()
    return this.getState()
  }

  writeAtomic(state) {
    const temporaryPath = `${this.filePath}.${process.pid}.${randomUUID()}.tmp`
    let descriptor
    try {
      descriptor = fs.openSync(temporaryPath, 'w', 0o600)
      fs.writeFileSync(descriptor, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
      fs.fsyncSync(descriptor)
      fs.closeSync(descriptor)
      descriptor = undefined
      fs.renameSync(temporaryPath, this.filePath)
      this.signature = this.fileSignature()
    } catch (error) {
      if (descriptor !== undefined) fs.closeSync(descriptor)
      try {
        fs.unlinkSync(temporaryPath)
      } catch {}
      throw error
    }
  }
}

module.exports = {
  JsonStore,
  SESSION_DURATION_MS,
  WHOLESALE_PRICE_RATIO,
  calculateCashSummary,
  closeExpiredSessions,
  createSeedState,
  inventoryStatus,
  isSessionExpired,
  normalizeState,
  resolveWholesalePrice,
  serializeProduct
}
