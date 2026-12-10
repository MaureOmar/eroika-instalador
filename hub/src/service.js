'use strict'

const { SESSION_DURATION_MS, WHOLESALE_PRICE_RATIO, closeExpiredSessions, isSessionExpired, resolveWholesalePrice, serializeProduct } = require('./db')
const { barcodeKey, findProductByBarcode, isValidBarcode, normalizeBarcode } = require('./barcode')

/** Identidad del servicio: sin rutas, sin nombres de operarios ni credenciales. */
const HUB_VERSION = require('../package.json').version
const HUB_STARTED_AT = new Date().toISOString()

const PAYMENT_METHODS = [
  { id: 'efectivo', label: 'Efectivo' },
  { id: 'debito', label: 'Tarjeta' },
  { id: 'credito', label: 'Tarjeta' },
  { id: 'transferencia', label: 'Transferencia' }
]

const SALE_TYPES = [
  { id: 'retail', label: 'Cobro por Menor' },
  { id: 'wholesale', label: 'Cobro por Mayor' }
]

const SALE_TYPE_ALIASES = {
  retail: 'retail',
  minorista: 'retail',
  menor: 'retail',
  wholesale: 'wholesale',
  mayorista: 'wholesale',
  mayor: 'wholesale'
}

const PAYMENT_ALIASES = {
  efectivo: 'efectivo',
  debito: 'debito',
  credito: 'credito',
  tarjeta: 'credito',
  transferencia: 'transferencia'
}

class HttpError extends Error {
  constructor(status, errors, message) {
    super(message || 'Solicitud inválida')
    this.status = status
    this.errors = errors || { general: this.message }
  }
}

function round2(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100
}

/**
 * Convierte un valor a numero. Si llega como texto, acepta el formato
 * argentino: `18.000` son dieciocho mil (punto de miles) y la coma es decimal.
 */
function parseNumericInput(value) {
  if (typeof value !== 'string') return Number(value)
  const trimmed = value.trim()
  if (!trimmed) return NaN
  if (/^-?\d{1,3}([.,]\d{3})+$/.test(trimmed)) {
    return Number(trimmed.replace(/[.,]/g, ''))
  }
  if (/^-?\d+([.,]\d+)?$/.test(trimmed)) {
    return Number(trimmed.replace(',', '.'))
  }
  return NaN
}

function positiveNumber(value, field, { allowZero = true } = {}) {
  const number = parseNumericInput(value)
  if (!Number.isFinite(number) || (allowZero ? number < 0 : number <= 0)) {
    throw new HttpError(400, { [field]: allowZero ? 'Debe ser un número mayor o igual a 0.' : 'Debe ser un número mayor que 0.' })
  }
  return number
}

function integerNumber(value, field, { allowZero = true, max } = {}) {
  const number = positiveNumber(value, field, { allowZero })
  if (!Number.isInteger(number)) {
    throw new HttpError(400, { [field]: 'Debe ser un número entero.' })
  }
  if (max !== undefined && number > max) {
    throw new HttpError(400, { [field]: `No puede ser mayor que ${max}.` })
  }
  return number
}

function normalizePaymentMethod(value) {
  const normalized = String(value ?? '').trim().toLowerCase()
  const method = PAYMENT_ALIASES[normalized]
  if (!method) {
    throw new HttpError(400, { paymentMethod: 'Método de pago inválido.' })
  }
  return method
}

function paymentLabel(method) {
  return PAYMENT_METHODS.find((candidate) => candidate.id === method)?.label ?? 'Efectivo'
}

function saleTypeLabel(saleType) {
  return SALE_TYPES.find((candidate) => candidate.id === saleType)?.label ?? SALE_TYPES[0].label
}

function normalizeSaleType(value) {
  const normalized = String(value ?? '').trim().toLowerCase()
  const saleType = SALE_TYPE_ALIASES[normalized]
  if (!saleType) {
    throw new HttpError(400, { saleType: 'Selecciona cobro por menor o por mayor.' })
  }
  return saleType
}

function parseIsoDate(value) {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

function saleDate(sale) {
  return parseIsoDate(sale.createdAt || sale.date) ?? new Date(0)
}

function normalizeSale(sale) {
  const items = Array.isArray(sale.items) ? sale.items : []
  const computedUnits = items.reduce((total, item) => total + (Number(item.quantity) || 0), 0)
  const units = computedUnits || Number(sale.itemsCount) || 0
  const itemsCount = sale.itemsCount ?? units
  const createdAt = sale.createdAt || `${sale.date}T00:00:00.000Z`
  return {
    ...sale,
    createdAt,
    date: sale.date || createdAt.slice(0, 10),
    client: sale.client || 'Consumidor Final',
    items,
    itemsCount,
    units,
    saleType: sale.saleType || 'retail',
    saleTypeLabel: sale.saleTypeLabel || saleTypeLabel(sale.saleType || 'retail'),
    subtotal: Number(sale.subtotal ?? sale.total) || 0,
    discountTotal: Number(sale.discountTotal) || 0,
    lineCount: items.length,
    hasPromotion: items.some((item) => (Number(item.discountPercent) || 0) > 0),
    paymentMethodLabel: sale.paymentMethodLabel || paymentLabel(sale.paymentMethod),
    paymentLabel: sale.paymentMethodLabel || paymentLabel(sale.paymentMethod),
    itemsSummary: items.map((item) => `${item.quantity} x ${item.name}`).join(', ')
  }
}

function matchesSearch(sale, term) {
  if (!term) return true
  const normalized = term.toLowerCase()
  const haystack = [
    sale.id,
    sale.receiptNumber,
    sale.ticketNumber,
    sale.client,
    sale.cashier,
    ...(sale.items || []).flatMap((item) => [item.name, item.sku, item.code])
  ].filter(Boolean).join(' ').toLowerCase()
  return haystack.includes(normalized)
}

function productWithCode(product) {
  const serialized = serializeProduct(product)
  return { ...serialized, code: product.sku, codeName: product.sku }
}

function findProduct(products, identifier) {
  const normalized = String(identifier)
  const key = barcodeKey(normalized)
  return products.find(
    (product) =>
      String(product.id) === normalized ||
      (key !== '' && barcodeKey(product.barcode) === key) ||
      product.sku === normalized
  )
}

/**
 * El codigo de barras es el identificador del producto: obligatorio, unico y
 * con el mismo formato venga del lector, de la camara o del teclado.
 */
function barcodeInput(value) {
  const barcode = normalizeBarcode(value)
  if (!barcode) {
    throw new HttpError(400, { barcode: 'El código de barras es obligatorio.' })
  }
  if (!isValidBarcode(barcode)) {
    throw new HttpError(400, {
      barcode: 'El código de barras no tiene un formato válido (entre 4 y 64 caracteres: letras, números, guiones o guiones bajos).'
    })
  }
  return barcode
}

function movementDirection(movement) {
  return movement.type === 'expense' ? 'expense' : 'income'
}

function createHubService(store) {
  function audit(event, details = {}) {
    const payload = Object.entries(details)
      .filter(([, value]) => value !== undefined && value !== null)
      .map(([key, value]) => `${key}=${value}`)
      .join(' ')
    process.stdout.write(`[caja] ${event}${payload ? ` ${payload}` : ''}\n`)
  }

  function expireSessions() {
    const state = store.getState()
    const expired = state.cashSessions.filter((session) => session.status === 'open' && isSessionExpired(session))
    if (!expired.length) return expired
    store.transact((draft) => {
      closeExpiredSessions(draft)
    })
    for (const session of expired) {
      audit('caja vencida', { id: session.id, cajero: session.cashier, sucursal: session.branch })
    }
    return expired
  }

  function openSessionFrom(state) {
    return state.cashSessions.find((session) => session.status === 'open') ?? null
  }

  function calculateCashSummary(state, session) {
    if (!session) {
      return {
        session: null,
        policy: { durationMs: SESSION_DURATION_MS },
        movimientos: [],
        ventas: [],
        ingresos: { ventas: 0, manuales: 0, total: 0 },
        egresos: { total: 0 },
        saldoTotal: 0,
        saldoEfectivo: 0,
        porMedioPago: PAYMENT_METHODS.map((method) => ({ ...method, count: 0, total: 0 })),
        cantidadVentas: 0,
        cantidadMov: 0
      }
    }

    const ventas = state.sales.filter((sale) => sale.sessionId === session.id).map(normalizeSale)
    const movimientos = state.cashMovements.filter((movement) => movement.sessionId === session.id)
    const manualMovements = movimientos.filter((movement) => movement.source !== 'sale')
    const ingresosVentas = round2(ventas.reduce((total, sale) => total + sale.total, 0))
    const ingresosManuales = round2(manualMovements.filter((movement) => movementDirection(movement) === 'income').reduce((total, movement) => total + (Number(movement.amount) || 0), 0))
    const egresosTotal = round2(manualMovements.filter((movement) => movementDirection(movement) === 'expense').reduce((total, movement) => total + (Number(movement.amount) || 0), 0))
    const openingBalance = Number(session.initialBalance ?? session.openingBalance) || 0

    const porMedioPago = PAYMENT_METHODS.map((method) => {
      const matching = ventas.filter((sale) => sale.paymentMethod === method.id)
      return {
        ...method,
        count: matching.length,
        total: round2(matching.reduce((total, sale) => total + sale.total, 0))
      }
    })

    const efectivoSales = round2(ventas.filter((sale) => sale.paymentMethod === 'efectivo').reduce((total, sale) => total + sale.total, 0))
    const efectivoManualIngresos = round2(manualMovements.filter((movement) => movementDirection(movement) === 'income' && (movement.paymentMethod || 'efectivo') === 'efectivo').reduce((total, movement) => total + (Number(movement.amount) || 0), 0))
    const efectivoManualEgresos = round2(manualMovements.filter((movement) => movementDirection(movement) === 'expense' && (movement.paymentMethod || 'efectivo') === 'efectivo').reduce((total, movement) => total + (Number(movement.amount) || 0), 0))

    return {
      session: { ...session },
      policy: { durationMs: SESSION_DURATION_MS },
      movimientos: movimientos.map((movement) => ({ ...movement })),
      ventas,
      ingresos: {
        ventas: ingresosVentas,
        manuales: ingresosManuales,
        total: round2(ingresosVentas + ingresosManuales)
      },
      egresos: { total: egresosTotal },
      saldoTotal: round2(openingBalance + ingresosVentas + ingresosManuales - egresosTotal),
      saldoEfectivo: round2(openingBalance + efectivoSales + efectivoManualIngresos - efectivoManualEgresos),
      porMedioPago,
      cantidadVentas: ventas.length,
      cantidadMov: movimientos.length
    }
  }

  function branchInput(value, { partial = false } = {}) {
    if (value === undefined || value === null || value === '') {
      if (partial) return undefined
      return 1
    }
    const parsed = Number(value)
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 2) {
      throw new HttpError(400, { branch: 'La sucursal debe ser 1 o 2.' })
    }
    return parsed
  }

  function productInput(payload, { partial = false } = {}) {
    const output = {}
    const fields = ['name', 'category', 'branch', 'barcode', 'price', 'wholesalePrice', 'cost', 'stock', 'minStock']
    for (const field of fields) {
      if (payload[field] === undefined) {
        if (!partial) output[field] = ''
        continue
      }
      output[field] = payload[field]
    }
    if (!partial || output.name !== undefined) {
      output.name = String(output.name ?? '').trim()
      if (!output.name) throw new HttpError(400, { name: 'El nombre es obligatorio.' })
    }
    if (!partial || output.category !== undefined) {
      output.category = String(output.category ?? '').trim()
      if (!output.category) throw new HttpError(400, { category: 'La categoría es obligatoria.' })
    }
    if (!partial || output.branch !== undefined) output.branch = branchInput(output.branch, { partial })
    if (!partial || output.barcode !== undefined) output.barcode = barcodeInput(output.barcode)
    if (!partial || output.price !== undefined) output.price = positiveNumber(output.price, 'price')
    if (!partial || output.wholesalePrice !== undefined) {
      if (output.wholesalePrice === '' || output.wholesalePrice === undefined) {
        if (!partial) output.wholesalePrice = Math.round(output.price * WHOLESALE_PRICE_RATIO)
      } else {
        output.wholesalePrice = positiveNumber(output.wholesalePrice, 'wholesalePrice')
      }
    }
    if (!partial && !(output.wholesalePrice > 0)) {
      output.wholesalePrice = Math.round(output.price * WHOLESALE_PRICE_RATIO)
    }
    if (!partial || output.cost !== undefined) output.cost = positiveNumber(output.cost, 'cost')
    if (!partial || output.stock !== undefined) output.stock = integerNumber(output.stock, 'stock')
    if (!partial || output.minStock !== undefined) output.minStock = integerNumber(output.minStock, 'minStock')
    return output
  }

  function getCashSession() {
    expireSessions()
    const state = store.getState()
    const session = openSessionFrom(state)
    return calculateCashSummary(state, session)
  }

  function createSale(payload = {}) {
    const idempotencyKey = payload.idempotencyKey ? String(payload.idempotencyKey).trim() : ''
    if (idempotencyKey) {
      const existingId = store.getState().idempotencyKeys[idempotencyKey]
      if (existingId) {
        const existing = store.getState().sales.find((sale) => sale.id === existingId)
        if (existing) return { sale: normalizeSale(existing), duplicate: true }
      }
    }

    const expiredSessions = expireSessions()
    const requestedItems = Array.isArray(payload.items) ? payload.items : []
    if (!requestedItems.length) throw new HttpError(400, { items: 'Agrega al menos un producto.' })

    return store.transact((state) => {
      if (idempotencyKey && state.idempotencyKeys[idempotencyKey]) {
        const existing = state.sales.find((sale) => sale.id === state.idempotencyKeys[idempotencyKey])
        if (existing) return { sale: normalizeSale(existing), duplicate: true }
      }

      const session = openSessionFrom(state)
      if (!session) {
        const lastSession = [...state.cashSessions].sort((a, b) => new Date(b.openedAt) - new Date(a.openedAt))[0]
        const expiredByTimeout = expiredSessions.length > 0 || lastSession?.closedReason === 'timeout'
        if (expiredByTimeout) {
          audit('cobro rechazado: caja vencida', { id: lastSession?.id })
          throw new HttpError(409, { session: 'La caja venció. Tenés que abrir una caja nueva antes de cobrar.' })
        }
        audit('cobro rechazado: no hay caja abierta')
        throw new HttpError(400, { session: 'No hay una caja abierta. Apertura obligatoria antes de cobrar.' })
      }
      if (isSessionExpired(session)) {
        audit('cobro rechazado: caja vencida', { id: session.id })
        throw new HttpError(409, { session: 'La caja venció. Tenés que abrir una caja nueva antes de cobrar.' })
      }

      const paymentMethod = normalizePaymentMethod(payload.paymentMethod)
      const saleType = normalizeSaleType(payload.saleType)
      const client = String(payload.client ?? '').trim()
      if (!client) throw new HttpError(400, { client: 'El cliente es obligatorio.' })

      const catalog = new Map(state.products.map((product) => [product.id, product]))
      const items = requestedItems.map((requested, index) => {
        const product = catalog.get(requested.productId)
        if (!product) throw new HttpError(400, { items: `El producto seleccionado en la posición ${index + 1} no existe.` })
        const quantity = integerNumber(requested.quantity, `items.${index}.quantity`, { allowZero: false })
        if (quantity > product.stock) {
          throw new HttpError(400, {
            items: `${product.name} no tiene stock suficiente. Disponible: ${product.stock}.`,
            stockErrors: [{ productId: product.id, code: product.sku, name: product.name, requested: quantity, available: product.stock }]
          })
        }
        const discountPercent = requested.discountPercent === undefined ? 0 : Number(requested.discountPercent)
        if (!Number.isFinite(discountPercent) || discountPercent < 0 || discountPercent > 100) {
          throw new HttpError(400, { items: `El descuento de ${product.name} debe estar entre 0 y 100.` })
        }
        const unitPrice = saleType === 'wholesale' ? resolveWholesalePrice(product) : product.price
        const gross = round2(unitPrice * quantity)
        const discountAmount = round2(gross * discountPercent / 100)
        const subtotal = round2(gross - discountAmount)
        return {
          productId: product.id,
          code: product.sku,
          barcode: product.barcode ?? '',
          sku: product.sku,
          name: product.name,
          quantity,
          unitPrice,
          discountPercent,
          gross,
          discountAmount,
          subtotal
        }
      })

      const createdAt = new Date().toISOString()
      const receiptNumber = `T-${state.counters.nextReceiptNumber}`
      const sale = {
        id: receiptNumber,
        receiptNumber,
        ticketNumber: receiptNumber,
        sessionId: session.id,
        createdAt,
        date: createdAt.slice(0, 10),
        cashier: String(payload.cashier || session.cashier || '').trim(),
        branch: session.branch ?? 1,
        client,
        paymentMethod,
        paymentMethodLabel: paymentLabel(paymentMethod),
        saleType,
        saleTypeLabel: saleTypeLabel(saleType),
        items,
        subtotal: round2(items.reduce((total, item) => total + item.gross, 0)),
        discountTotal: round2(items.reduce((total, item) => total + item.discountAmount, 0)),
        total: round2(items.reduce((total, item) => total + item.subtotal, 0)),
        itemsCount: items.reduce((total, item) => total + item.quantity, 0)
      }

      const inventoryMovements = items.map((item) => {
        const product = state.products.find((candidate) => candidate.id === item.productId)
        product.stock -= item.quantity
        return {
          id: `IM-${String(state.counters.nextInventoryMovementId).padStart(4, '0')}`,
          type: 'sale_out',
          direction: 'out',
          productId: product.id,
          sku: product.sku,
          code: product.sku,
          name: product.name,
          quantity: item.quantity,
          beforeStock: product.stock + item.quantity,
          afterStock: product.stock,
          saleId: sale.id,
          ticketId: receiptNumber,
          sessionId: session.id,
          operator: sale.cashier,
          createdAt
        }
      })

      const cashMovement = {
        id: `CM-${String(state.counters.nextCashMovementId).padStart(4, '0')}`,
        sessionId: session.id,
        type: 'income',
        source: 'sale',
        amount: sale.total,
        description: `Venta ${receiptNumber} - ${client}`,
        paymentMethod,
        paymentMethodLabel: paymentLabel(paymentMethod),
        saleId: sale.id,
        createdAt
      }

      state.counters.nextReceiptNumber += 1
      state.counters.nextInventoryMovementId += inventoryMovements.length
      state.counters.nextCashMovementId += 1
      state.sales.push(sale)
      state.inventoryMovements.push(...inventoryMovements)
      state.cashMovements.push(cashMovement)
      if (idempotencyKey) state.idempotencyKeys[idempotencyKey] = sale.id

      audit('venta registrada', {
        comprobante: sale.receiptNumber,
        caja: session.id,
        total: sale.total
      })

      return { sale: normalizeSale(sale), duplicate: false, movement: cashMovement, inventoryMovements }
    })
  }

  function rankingFrom(state) {
    const ranking = new Map()
    for (const sale of state.sales) {
      for (const item of sale.items || []) {
        const current = ranking.get(item.productId) ?? {
          productId: item.productId,
          code: item.code || item.sku,
          barcode: item.barcode ?? '',
          sku: item.sku || item.code,
          name: item.name,
          units: 0,
          revenue: 0,
          discounts: 0
        }
        current.units += Number(item.quantity) || 0
        current.revenue = round2(current.revenue + (Number(item.subtotal) || 0))
        current.discounts = round2(current.discounts + (Number(item.discountAmount) || 0))
        ranking.set(item.productId, current)
      }
    }
    return [...ranking.values()].sort((a, b) => b.units - a.units || b.revenue - a.revenue)
  }

  function dashboard() {
    expireSessions()
    const state = store.getState()
    const now = new Date()
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
    const weekStart = new Date(today)
    weekStart.setDate(weekStart.getDate() - 6)
    const sales = state.sales.map(normalizeSale)
    const todaySales = sales.filter((sale) => saleDate(sale) >= today)
    const weekSales = sales.filter((sale) => saleDate(sale) >= weekStart)
    const totalRaised = round2(sales.reduce((total, sale) => total + sale.total, 0))
    const ranking = rankingFrom(state)
    const session = openSessionFrom(state)
    const sessions = [...state.cashSessions].sort((a, b) => new Date(b.openedAt) - new Date(a.openedAt))
    const promotionsWeek = weekSales.filter((sale) => sale.hasPromotion)

    return {
      caja: calculateCashSummary(state, session),
      raisedToday: round2(todaySales.reduce((total, sale) => total + sale.total, 0)),
      raisedWeek: round2(weekSales.reduce((total, sale) => total + sale.total, 0)),
      totalRaised,
      averageTicket: sales.length ? round2(totalRaised / sales.length) : 0,
      salesToday: todaySales.length,
      salesWeek: weekSales.length,
      salesTotal: sales.length,
      unitsSold: sales.reduce((total, sale) => total + sale.units, 0),
      unitsWeek: weekSales.reduce((total, sale) => total + sale.units, 0),
      topProduct: ranking[0] ?? null,
      ranking: ranking.slice(0, 8),
      paymentSplit: PAYMENT_METHODS.map((method) => {
        const matching = sales.filter((sale) => sale.paymentMethod === method.id)
        return { ...method, count: matching.length, total: round2(matching.reduce((total, sale) => total + sale.total, 0)) }
      }),
      saleTypeSplit: SALE_TYPES.map((type) => {
        const matching = sales.filter((sale) => (sale.saleType || 'retail') === type.id)
        const total = round2(matching.reduce((sum, sale) => sum + sale.total, 0))
        return {
          ...type,
          count: matching.length,
          total,
          averageTicket: matching.length ? round2(total / matching.length) : 0
        }
      }),
      lowStock: state.products.filter((product) => product.stock <= product.minStock).map((product) => ({
        id: product.id,
        code: product.sku,
        sku: product.sku,
        name: product.name,
        stock: product.stock,
        minStock: product.minStock
      })).sort((a, b) => a.stock - b.stock),
      promotionsWeek: promotionsWeek.length,
      discountWeek: round2(promotionsWeek.reduce((total, sale) => total + sale.discountTotal, 0)),
      lastSession: sessions[0] ?? null,
      lastClosedSession: sessions.find((candidate) => candidate.status !== 'open') ?? null,
      productCount: state.products.length,
      stockValue: round2(state.products.reduce((total, product) => total + product.stock * product.cost, 0)),
      recentSales: sales.slice().sort((a, b) => saleDate(b) - saleDate(a)).slice(0, 10)
    }
  }

  return {
    health() {
      return {
        ok: true,
        role: 'print-bridge',
        environment: 'DEMOSTRACION_LOCAL',
        service: 'eroika-local-hub',
        version: HUB_VERSION,
        startedAt: HUB_STARTED_AT,
        timestamp: new Date().toISOString()
      }
    },

    listProducts() {
      return store.getState().products.map(productWithCode)
    },

    getProduct(identifier) {
      const product = findProduct(store.getState().products, identifier)
      if (!product) throw new HttpError(404, { product: 'Producto no encontrado.' })
      return productWithCode(product)
    },

    createProduct(payload = {}) {
      const input = productInput(payload)
      return store.transact((state) => {
        if (state.products.some((product) => barcodeKey(product.barcode) === barcodeKey(input.barcode))) {
          throw new HttpError(400, { barcode: 'Ese código de barras ya está registrado en otro producto.' })
        }
        // Identificador interno: para los productos nuevos es el propio codigo
        // de barras. Si choca con un SKU historico se genera uno tecnico para
        // no romper los datos ya guardados.
        const internalCode = state.products.some((product) => product.sku === input.barcode)
          ? `ERK-${String(state.counters.nextProductId).padStart(3, '0')}`
          : input.barcode
        const product = {
          id: state.counters.nextProductId,
          sku: internalCode,
          code: internalCode,
          ...input
        }
        state.counters.nextProductId += 1
        state.products.push(product)
        return productWithCode(product)
      })
    },

    updateProduct(identifier, payload = {}) {
      const input = productInput(payload, { partial: true })
      return store.transact((state) => {
        const product = findProduct(state.products, identifier)
        if (!product) throw new HttpError(404, { product: 'Producto no encontrado.' })
        if (input.barcode && state.products.some((candidate) => candidate.id !== product.id && barcodeKey(candidate.barcode) === barcodeKey(input.barcode))) {
          throw new HttpError(400, { barcode: 'Ese código de barras ya está registrado en otro producto.' })
        }
        Object.assign(product, input)
        return productWithCode(product)
      })
    },

    deleteProduct(identifier) {
      return store.transact((state) => {
        const key = barcodeKey(identifier)
        const index = state.products.findIndex(
          (product) =>
            String(product.id) === String(identifier) ||
            product.sku === identifier ||
            (key !== '' && barcodeKey(product.barcode) === key)
        )
        if (index === -1) throw new HttpError(404, { product: 'Producto no encontrado.' })
        const [removed] = state.products.splice(index, 1)
        return { deleted: true, product: productWithCode(removed) }
      })
    },

    bulkPrices(payload = {}) {
      const updates = Array.isArray(payload.updates) ? payload.updates : []
      if (!updates.length) throw new HttpError(400, { updates: 'Agrega al menos una actualización.' })
      return store.transact((state) => {
        const results = updates.map((update) => {
          const product = findProduct(state.products, update.productId ?? update.id)
          if (!product) throw new HttpError(404, { product: `Producto ${update.productId ?? update.id} no encontrado.` })
          product.price = positiveNumber(update.price, 'price')
          if (update.wholesalePrice !== undefined) {
            product.wholesalePrice = positiveNumber(update.wholesalePrice, 'wholesalePrice')
          }
          return productWithCode(product)
        })
        return { updated: results.length, products: results }
      })
    },

    categories() {
      return [...new Set(store.getState().products.map((product) => product.category))].sort()
    },

    findByCode(code) {
      const product = findProduct(store.getState().products, code)
      if (!product) throw new HttpError(404, { product: 'Producto no encontrado.' })
      return productWithCode(product)
    },

    /**
     * Busqueda canonica por codigo de barras: coincidencia exacta sobre el
     * codigo normalizado. Es la que usan Caja (escanner, camara y teclado) y
     * Stock, asi ambos proyectos comparten el mismo criterio.
     */
    findByBarcode(code) {
      const product = findProductByBarcode(store.getState().products, code)
      if (!product) {
        throw new HttpError(404, {
          product: `El codigo ${normalizeBarcode(code) || '(vacio)'} no esta registrado en el catalogo.`
        })
      }
      return productWithCode(product)
    },

    checkStock(items = []) {
      const products = store.getState().products
      const errors = []
      for (const item of items) {
        const product = findProduct(products, item.productId ?? item.barcode ?? item.code ?? item.sku)
        const quantity = Number(item.quantity) || 0
        if (!product) {
          errors.push({ productId: item.productId, code: item.code, message: 'Producto no encontrado.', available: 0 })
        } else if (quantity > product.stock) {
          errors.push({ productId: product.id, code: product.sku, name: product.name, message: `Stock insuficiente. Disponible: ${product.stock}.`, requested: quantity, available: product.stock })
        }
      }
      return { ok: errors.length === 0, errors }
    },

    listSales(filters = {}) {
      const search = String(filters.search ?? '').trim()
      const onlyPromotions = filters.onlyPromotions === true || filters.onlyPromotions === 'true'
      const direction = filters.sortOrder === 'asc' ? 1 : -1
      let sales = store.getState().sales.map(normalizeSale).filter((sale) => matchesSearch(sale, search))
      if (onlyPromotions) sales = sales.filter((sale) => sale.hasPromotion)
      sales.sort((a, b) => {
        if (filters.sortBy === 'total') return (a.total - b.total) * direction
        if (filters.sortBy === 'cantidad' || filters.sortBy === 'itemsCount') return (a.units - b.units) * direction
        if (filters.sortBy === 'descuento') return (a.discountTotal - b.discountTotal) * direction
        return (saleDate(a) - saleDate(b)) * direction
      })
      const limit = Number(filters.limit)
      if (Number.isFinite(limit) && limit > 0) sales = sales.slice(0, limit)
      return sales
    },

    createSale,

    ranking() {
      return rankingFrom(store.getState())
    },

    inventoryMovements(filters = {}) {
      let movements = [...store.getState().inventoryMovements]
      if (filters.productId) movements = movements.filter((movement) => String(movement.productId) === String(filters.productId))
      if (filters.type) movements = movements.filter((movement) => movement.type === filters.type)
      return movements.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    },

    operators() {
      return store.getState().operators.map((operator) => ({ ...operator }))
    },

    getCashSession,

    openCashSession(payload = {}) {
      expireSessions()
      const cashier = String(payload.cashier ?? '').trim()
      if (!cashier) throw new HttpError(400, { cashier: 'El nombre del cajero es obligatorio.' })
      const branch = branchInput(payload.branch)
      const initialBalance = positiveNumber(payload.initialBalance ?? 0, 'initialBalance')
      return store.transact((state) => {
        const existing = openSessionFrom(state)
        if (existing) throw new HttpError(400, { session: 'Ya existe una caja abierta.' })
        const openedAt = new Date()
        const session = {
          id: `CS-${String(state.counters.nextCashSessionId).padStart(4, '0')}`,
          cashier,
          branch,
          initialBalance,
          openingBalance: initialBalance,
          openedAt: openedAt.toISOString(),
          expiresAt: new Date(openedAt.getTime() + SESSION_DURATION_MS).toISOString(),
          status: 'open',
          closedAt: null,
          closedReason: null,
          closingBalance: null
        }
        state.counters.nextCashSessionId += 1
        state.cashSessions.push(session)
        const existingOperator = state.operators.find((operator) => operator.name.toLowerCase() === cashier.toLowerCase())
        if (existingOperator) {
          existingOperator.branch = branch
          session.operatorId = existingOperator.id
        } else {
          const operatorId = state.counters.nextOperatorId
          state.operators.push({ id: operatorId, name: cashier, branch })
          session.operatorId = operatorId
          state.counters.nextOperatorId += 1
        }
        audit('caja abierta', {
          id: session.id,
          cajero: cashier,
          sucursal: branch,
          saldoInicial: initialBalance,
          vence: session.expiresAt
        })
        return calculateCashSummary(state, session)
      })
    },

    closeCashSession(payload = {}) {
      expireSessions()
      const reason = payload.reason === 'timeout' ? 'timeout' : 'manual'
      return store.transact((state) => {
        const session = openSessionFrom(state)
        if (!session) {
          if (reason === 'timeout') {
            const last = [...state.cashSessions].sort((a, b) => new Date(b.openedAt) - new Date(a.openedAt))[0]
            if (last) {
              return {
                session: last,
                summary: calculateCashSummary(state, last),
                duplicate: true,
                expired: true,
                closed: true
              }
            }
          }
          throw new HttpError(404, { session: 'No hay una caja abierta.' })
        }

        const expired = isSessionExpired(session)
        if (reason === 'timeout' && !expired) {
          audit('cierre por vencimiento ignorado: la caja sigue vigente', {
            id: session.id,
            vence: session.expiresAt
          })
          return {
            session: { ...session },
            summary: calculateCashSummary(state, session),
            duplicate: false,
            expired: false,
            closed: false
          }
        }

        const summary = calculateCashSummary(state, session)
        session.status = 'closed'
        session.closedAt = reason === 'timeout' ? session.expiresAt : new Date().toISOString()
        session.closedReason = reason
        session.closingBalance = summary.saldoTotal
        session.autoClosed = reason === 'timeout'
        audit('caja cerrada', {
          id: session.id,
          motivo: session.closedReason,
          saldo: session.closingBalance
        })
        return {
          session: { ...session },
          summary: calculateCashSummary(state, session),
          duplicate: false,
          expired,
          closed: true
        }
      })
    },

    listCashMovements(filters = {}) {
      let movements = [...store.getState().cashMovements]
      if (filters.sessionId) movements = movements.filter((movement) => movement.sessionId === filters.sessionId)
      return movements.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    },

    createCashMovement(payload = {}) {
      expireSessions()
      const type = payload.type === 'expense' ? 'expense' : 'income'
      const amount = positiveNumber(payload.amount, 'amount', { allowZero: false })
      const description = String(payload.description ?? '').trim()
      if (!description) throw new HttpError(400, { description: 'La descripción es obligatoria.' })
      return store.transact((state) => {
        const session = openSessionFrom(state)
        if (!session) throw new HttpError(400, { session: 'No hay una caja abierta.' })
        const movement = {
          id: `CM-${String(state.counters.nextCashMovementId).padStart(4, '0')}`,
          sessionId: payload.sessionId || session.id,
          type,
          source: 'manual',
          amount,
          description,
          paymentMethod: 'efectivo',
          paymentMethodLabel: 'Efectivo',
          operator: String(payload.operator || session.cashier || '').trim(),
          createdAt: new Date().toISOString()
        }
        state.counters.nextCashMovementId += 1
        state.cashMovements.push(movement)
        return { ...movement }
      })
    },

    dashboard,

    reset() {
      store.reset()
      return { ok: true, environment: 'DEMOSTRACION_LOCAL' }
    }
  }
}

module.exports = {
  HttpError,
  PAYMENT_METHODS,
  SALE_TYPES,
  createHubService,
  normalizeSale
}
