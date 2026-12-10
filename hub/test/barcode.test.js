'use strict'

// Estas pruebas cubren el modo demo del hub (API local sobre demo-db.json).
// El punto de venta no usa esas rutas: se habilitan solo para verificarlas.
process.env.EROIKA_DEMO_API = '1'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { JsonStore } = require('../src/db')
const { createHubService } = require('../src/service')
const { createServer } = require('../src/server')
const { barcodeKey, findProductByBarcode, normalizeBarcode } = require('../src/barcode')

function createContext() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'eroika-barcode-'))
  const filePath = path.join(directory, 'db.json')
  const store = new JsonStore(filePath).init()
  const service = createHubService(store)
  return { directory, filePath, store, service }
}

test('normaliza el codigo como texto: conserva ceros, quita invisibles y espacios', () => {
  assert.equal(normalizeBarcode(' 0012345678905 '), '0012345678905')
  assert.equal(normalizeBarcode('7798123456888\r\n'), '7798123456888')
  assert.equal(normalizeBarcode('7798123456888\n'), '7798123456888')
  assert.equal(normalizeBarcode('﻿7798123456888'), '7798123456888')
  assert.equal(normalizeBarcode('7798\u00A0123456888'), '7798123456888')
  assert.equal(normalizeBarcode('7798   123456888'), '7798 123456888')
  assert.equal(normalizeBarcode('abc-123'), 'ABC-123')
  assert.equal(barcodeKey(' 7798-123 456 '), '7798123456')
  assert.equal(normalizeBarcode(''), '')
})

test('busca por codigo de barras con coincidencia exacta', () => {
  const products = [
    { id: 1, name: 'Collar', sku: 'ERK-001', barcode: '7798123456888' },
    { id: 2, name: 'Aretes', sku: 'ERK-002', barcode: '0012345678905' },
  ]

  assert.equal(findProductByBarcode(products, '7798123456888').id, 1)
  assert.equal(findProductByBarcode(products, ' 7798123456888 \r\n').id, 1)
  assert.equal(findProductByBarcode(products, '0012345678905').id, 2)
  assert.equal(findProductByBarcode(products, '779812345688'), null)
  assert.equal(findProductByBarcode(products, '77981234568888'), null)
  assert.equal(findProductByBarcode(products, '77981234568'), null)
  assert.equal(findProductByBarcode(products, ''), null)
})

test('el hub encuentra el producto por codigo de barras y no por SKU', () => {
  const { directory, service } = createContext()
  const created = service.createProduct({
    name: 'Collar Mariposa',
    category: 'Collares',
    branch: 1,
    barcode: '7798123456888',
    price: 12400,
    wholesalePrice: 7440,
    cost: 5000,
    stock: 10,
    minStock: 2,
  })

  const found = service.findByBarcode('7798123456888')
  assert.equal(found.id, created.id)
  assert.equal(found.name, 'Collar Mariposa')
  assert.equal(found.price, 12400)
  assert.equal(found.barcode, '7798123456888')
  assert.equal(found.stock, 10)

  assert.equal(service.findByBarcode('  7798123456888\r\n').id, created.id)
  fs.rmSync(directory, { recursive: true, force: true })
})

test('el hub informa cuando el codigo no esta registrado', () => {
  const { directory, service } = createContext()
  assert.throws(() => service.findByBarcode('7799999999999'), (error) => {
    assert.equal(error.status, 404)
    assert.match(error.errors.product, /no esta registrado en el catalogo/)
    return true
  })
  fs.rmSync(directory, { recursive: true, force: true })
})

test('no se puede registrar el mismo codigo de barras en dos productos', () => {
  const { directory, service } = createContext()
  service.createProduct({
    name: 'Collar',
    category: 'Collares',
    branch: 1,
    barcode: '7798123456888',
    price: 100,
    cost: 50,
    stock: 1,
    minStock: 1,
  })

  assert.throws(() => service.createProduct({
    name: 'Otro collar',
    category: 'Collares',
    branch: 1,
    barcode: ' 7798123456888 ',
    price: 100,
    cost: 50,
    stock: 1,
    minStock: 1,
  }), (error) => {
    assert.equal(error.status, 400)
    assert.match(error.errors.barcode, /ya está registrado/)
    return true
  })
  fs.rmSync(directory, { recursive: true, force: true })
})

test('el endpoint /api/products/barcode responde con el producto o 404', async () => {
  const { directory, store, service } = createContext()
  service.createProduct({
    name: 'Aretes Ala de Angel',
    category: 'Aretes',
    branch: 2,
    barcode: '0012345678905',
    price: 8900,
    cost: 3200,
    stock: 7,
    minStock: 2,
  })

  const server = createServer({ store, printingService: stubPrinting() })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`

  try {
    const found = await fetch(`${base}/api/products/barcode?code=${encodeURIComponent(' 0012345678905 \r\n')}`)
    assert.equal(found.status, 200)
    const payload = await found.json()
    assert.equal(payload.name, 'Aretes Ala de Angel')
    assert.equal(payload.barcode, '0012345678905')
    assert.equal(payload.price, 8900)
    assert.equal(payload.stock, 7)

    const missing = await fetch(`${base}/api/products/barcode?code=7799999999999`)
    assert.equal(missing.status, 404)
    const missingPayload = await missing.json()
    assert.match(missingPayload.errors.product, /no esta registrado en el catalogo/)
  } finally {
    await new Promise((resolve) => server.close(resolve))
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('el codigo con ceros iniciales se conserva en el producto creado', () => {
  const { directory, service } = createContext()
  const created = service.createProduct({
    name: 'Producto con cero inicial',
    category: 'Accesorios',
    branch: 1,
    barcode: '0012345678905',
    price: 1000,
    cost: 500,
    stock: 3,
    minStock: 1,
  })
  assert.equal(created.barcode, '0012345678905')
  assert.equal(service.findByBarcode('0012345678905').id, created.id)
  fs.rmSync(directory, { recursive: true, force: true })
})

test('recorrido completo: Stock carga el producto y Caja lo encuentra por el codigo', async () => {
  const { directory, store, service } = createContext()
  const server = createServer({ store, printingService: stubPrinting() })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`

  try {
    // 1. Stock da de alta el producto con el codigo capturado por el lector.
    const created = await fetch(`${base}/api/products`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Collar Mariposa Cristal',
        category: 'Collares',
        branch: 1,
        barcode: '7798123456888',
        price: 12400,
        wholesalePrice: 7440,
        cost: 5000,
        stock: 12,
        minStock: 3
      })
    })
    assert.equal(created.status, 201)
    const createdPayload = await created.json()
    assert.equal(createdPayload.barcode, '7798123456888')

    // 2. El catalogo de Caja incluye el producto con su codigo de barras.
    const catalog = await (await fetch(`${base}/api/products`)).json()
    const inCatalog = catalog.find((product) => product.barcode === '7798123456888')
    assert.ok(inCatalog, 'el producto de Stock tiene que aparecer en el catalogo de Caja')
    assert.equal(inCatalog.name, 'Collar Mariposa Cristal')
    assert.equal(inCatalog.price, 12400)

    // 3. Caja escanea el codigo: lo encuentra y conserva nombre, precio e id.
    const scanned = await (await fetch(`${base}/api/products/barcode?code=7798123456888`)).json()
    assert.equal(scanned.id, inCatalog.id)
    assert.equal(scanned.name, inCatalog.name)
    assert.equal(scanned.price, inCatalog.price)
    assert.equal(scanned.barcode, inCatalog.barcode)

    // 4. Caja lo busca escribiendo el codigo a mano (mismo criterio).
    const typed = await (await fetch(`${base}/api/products/barcode?code=${encodeURIComponent('  7798123456888  ')}`)).json()
    assert.equal(typed.id, inCatalog.id)

    // 5. Busqueda por nombre (no cambia el criterio de identificacion).
    const byName = catalog.filter((product) => product.name.toLowerCase().includes('collar mariposa cristal'))
    assert.ok(byName.some((product) => product.id === inCatalog.id), 'la busqueda por nombre debe encontrarlo')

    // 6. Un codigo inexistente se informa como no registrado.
    const missing = await fetch(`${base}/api/products/barcode?code=7799999999999`)
    assert.equal(missing.status, 404)
  } finally {
    await new Promise((resolve) => server.close(resolve))
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('un producto ya cargado sigue encontrandose por su codigo aunque tenga SKU interno', () => {
  const { directory, service } = createContext()
  const updated = service.updateProduct('1', { barcode: '7798123456888' })

  assert.equal(updated.sku, 'ERK-001')
  assert.equal(updated.barcode, '7798123456888')
  assert.equal(service.findByBarcode('7798123456888').id, 1)
  assert.equal(service.findByBarcode(' 7798123456888\r\n').id, 1)
  fs.rmSync(directory, { recursive: true, force: true })
})

function stubPrinting() {
  return {
    status: async () => ({ printer: 'POS-80C', available: true, transport: 'usb-direct', device: '/dev/usb/lp1' }),
    printSale: async (receiptNumber) => ({ ok: true, receiptNumber, latencyMs: 400 }),
    printTest: async () => ({ ok: true }),
    printDiagnostic: async () => ({ ok: true })
  }
}
