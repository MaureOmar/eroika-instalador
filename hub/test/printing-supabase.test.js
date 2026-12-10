'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createPrintingService } = require('../src/printing')
const { fetchSaleFromSupabase, normalizeSupabaseSale, readSupabaseConfig } = require('../src/supabase')
const { parseEnvFile, currentEnv } = require('../src/env')

function createTempDevice() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'eroika-print-'))
  const devicePath = path.join(directory, 'lp-test')
  fs.writeFileSync(devicePath, '')
  return { directory, devicePath }
}

const SALE_ROW = {
  id: 'sale-1',
  receipt_number: '1-01-000123',
  receiptNumber: '1-01-000123',
  session_id: 'ses-1',
  branch: 1,
  operator_name: 'Ana Gómez',
  client: 'Cliente Uno',
  payment_method: 'efectivo',
  payment_method_label: 'Efectivo',
  sale_type: 'wholesale',
  sale_type_label: 'Cobro por Mayor',
  subtotal: 60000,
  discount_total: 15000,
  total: 45000,
  date: '2026-12-04',
  created_at: '2026-12-04T10:30:00+00:00',
  items: [
    {
      product_id: 7,
      code: 'ERK-007',
      barcode: 'ERK-007',
      sku: 'ERK-007',
      name: 'Cinta',
      quantity: 3,
      unit_price: 20000,
      unitPrice: 20000,
      discount_percent: 25,
      discountPercent: 25,
      gross: 60000,
      discount_amount: 15000,
      discountAmount: 15000,
      subtotal: 45000
    }
  ]
}

test('el hub lee la venta en Supabase con el token del operario', async () => {
  const calls = []
  const fetchImpl = async (url, options) => {
    calls.push({ url, options })
    return {
      ok: true,
      status: 200,
      json: async () => SALE_ROW
    }
  }

  const sale = await fetchSaleFromSupabase({
    saleId: 'sale-1',
    accessToken: 'jwt-de-prueba',
    env: { SUPABASE_URL: 'https://proyecto.supabase.co', SUPABASE_ANON_KEY: 'sb_publishable_x' },
    fetchImpl
  })

  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://proyecto.supabase.co/rest/v1/rpc/get_sale')
  assert.equal(calls[0].options.headers.Authorization, 'Bearer jwt-de-prueba')
  assert.equal(calls[0].options.headers.apikey, 'sb_publishable_x')
  assert.deepEqual(JSON.parse(calls[0].options.body), { p_sale_id: 'sale-1' })
  assert.equal(sale.receiptNumber, '1-01-000123')
  assert.equal(sale.total, 45000)
  assert.equal(sale.items[0].unitPrice, 20000)
})

test('sin proyecto configurado el hub no intenta llamar a Supabase', async () => {
  const sale = await fetchSaleFromSupabase({
    saleId: 'sale-1',
    accessToken: 'jwt-de-prueba',
    env: {},
    fetchImpl: async () => {
      throw new Error('no debería llamar a la red')
    }
  })
  assert.equal(sale, null)
})

test('la configuración del hub sólo usa la clave pública', () => {
  const config = readSupabaseConfig({
    SUPABASE_URL: 'https://proyecto.supabase.co/',
    SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_x'
  })
  assert.equal(config.url, 'https://proyecto.supabase.co')
  assert.equal(config.key, 'sb_publishable_x')
  assert.equal(config.configured, true)
})

test('el ticket sale de la venta de Supabase y no de la base local del hub', async () => {
  const { directory, devicePath } = createTempDevice()
  const resolveCalls = []

  const printing = createPrintingService({
    store: { getState: () => ({ sales: [] }) },
    device: devicePath,
    transport: 'usb-direct',
    waitForPrint: false,
    resolveSale: async (context) => {
      resolveCalls.push(context)
      return normalizeSupabaseSale(SALE_ROW)
    }
  })

  const result = await printing.printSale('1-01-000123', { saleId: 'sale-1', accessToken: 'jwt-de-prueba' })

  assert.equal(resolveCalls.length, 1)
  assert.equal(resolveCalls[0].saleId, 'sale-1')
  assert.equal(resolveCalls[0].accessToken, 'jwt-de-prueba')
  assert.equal(result.receiptNumber, '1-01-000123')

  const written = fs.readFileSync(devicePath, 'latin1')
  assert.ok(written.includes('1-01-000123'), 'el ticket debe traer el comprobante')
  assert.ok(written.includes('Cliente Uno'), 'el ticket debe traer el cliente')
  assert.ok(written.includes('Cinta'), 'el ticket debe traer el producto')
  assert.ok(written.includes('45.000,00'), 'el ticket debe traer el total')

  fs.rmSync(directory, { recursive: true, force: true })
})

test('sin venta en Supabase el hub NO imprime datos locales', async () => {
  const { directory, devicePath } = createTempDevice()

  const printing = createPrintingService({
    store: {
      getState: () => ({
        sales: [{ id: 'sale-local', receiptNumber: '1-01-000009', total: 1000, items: [], client: 'Local' }]
      })
    },
    device: devicePath,
    transport: 'usb-direct',
    waitForPrint: false,
    resolveSale: async () => null
  })

  await assert.rejects(() => printing.printSale('1-01-000009', {}), (error) => {
    assert.equal(error.status, 404)
    assert.ok(error.errors.receiptNumber.includes('Supabase'))
    return true
  })
  assert.equal(fs.readFileSync(devicePath, 'utf8'), '', 'no debe escribirse ningún ticket con datos locales')

  fs.rmSync(directory, { recursive: true, force: true })
})

test('el archivo .env del hub se lee sin pisar el entorno', () => {
  const values = parseEnvFile([
    '# comentario',
    'SUPABASE_URL=https://proyecto.supabase.co',
    'SUPABASE_ANON_KEY="sb_publishable_x"',
    'VACIA=',
    'sin_igual'
  ].join('\n'))

  assert.equal(values.SUPABASE_URL, 'https://proyecto.supabase.co')
  assert.equal(values.SUPABASE_ANON_KEY, 'sb_publishable_x')
  assert.equal(values.VACIA, '')
  assert.equal(values.sin_igual, undefined)
})

test('el .env de esa PC manda sobre una variable vieja del proceso (cambio sin reiniciar)', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'eroika-env-'))
  const envPath = path.join(directory, '.env')
  fs.writeFileSync(envPath, 'SUPABASE_URL=https://nuevo.supabase.co\nSUPABASE_ANON_KEY=sb_publishable_nuevo\n')

  const previous = process.env.SUPABASE_URL
  process.env.SUPABASE_URL = 'https://viejo.supabase.co'
  try {
    const merged = currentEnv(envPath)
    assert.equal(merged.SUPABASE_URL, 'https://nuevo.supabase.co')
    assert.equal(merged.SUPABASE_ANON_KEY, 'sb_publishable_nuevo')
    assert.equal(merged.PATH, process.env.PATH, 'las variables que el .env no define se respetan')
  } finally {
    if (previous === undefined) delete process.env.SUPABASE_URL
    else process.env.SUPABASE_URL = previous
    fs.rmSync(directory, { recursive: true, force: true })
  }
})
