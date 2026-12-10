#!/usr/bin/env node
'use strict'

const HUB_URL = process.env.HUB_URL || 'http://127.0.0.1:8787'
const TOTAL = Number(process.argv[2] || 10)
const RESET = process.argv.includes('--reset')

const PAYMENTS = ['efectivo', 'tarjeta', 'transferencia']
const TYPES = ['retail', 'wholesale']
const CLIENTS = ['Cliente Mostrador', 'Cliente Mayorista', 'Kiosco Norte', 'Boutique Centro', 'Cliente Web']

async function call(method, path, body) {
  const response = await fetch(`${HUB_URL}${path}`, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  })
  const payload = await response.json().catch(() => null)
  if (!response.ok || payload?.ok === false) {
    const error = new Error(Object.values(payload?.errors ?? {})[0] || 'Error desconocido')
    error.fields = payload?.errors ?? {}
    throw error
  }
  return payload
}

async function main() {
  console.log(`=== EROika · prueba de ventas contra ${HUB_URL} ===\n`)

  const status = await call('GET', '/api/printing/status')
  console.log(`Impresora: ${status.printer} · ${status.transport} · ${status.device ?? 'sin dispositivo'} · ${status.available ? 'lista' : 'NO disponible'}`)
  console.log(`             ${status.message}\n`)

  if (RESET) {
    await call('POST', '/api/demo/reset', {})
    console.log('Datos demo restaurados.\n')
  }

  try {
    await call('POST', '/api/cash/session/open', { cashier: 'Prueba EROika', initialBalance: 0, branch: 1 })
    console.log('Caja abierta.\n')
  } catch (error) {
    console.log(`Caja: ${error.message} (se sigue con la sesión abierta)\n`)
  }

  const products = await call('GET', '/api/products')
  let printed = 0
  let failed = 0

  for (let index = 1; index <= TOTAL; index += 1) {
    const available = products.filter((product) => product.stock > 0)
    if (!available.length) {
      console.log(`  ${String(index).padStart(2)}/${TOTAL}  sin stock disponible (reiniciá con --reset)`)
      failed += 1
      continue
    }

    const product = available[(index - 1) % available.length]
    const quantity = Math.min(product.stock, (index % 3) + 1)
    const discountPercent = index % 3 === 0 ? 10 : 0
    const paymentMethod = PAYMENTS[index % PAYMENTS.length]
    const saleType = TYPES[index % TYPES.length]
    const client = CLIENTS[index % CLIENTS.length]

    try {
      const result = await call('POST', '/api/sales', {
        client,
        paymentMethod,
        saleType,
        items: [{ productId: product.id, quantity, discountPercent }]
      })
      const sale = result.sale
      product.stock -= quantity

      const print = await call('POST', '/api/printing/tickets', { receiptNumber: sale.receiptNumber })
      printed += 1
      console.log(`  ${String(index).padStart(2)}/${TOTAL}  ${sale.receiptNumber}  ${sale.saleTypeLabel}  $${sale.total}  impreso en ${print.latencyMs} ms (${print.transport})`)
    } catch (error) {
      failed += 1
      console.log(`  ${String(index).padStart(2)}/${TOTAL}  ERROR: ${error.message}`)
    }
  }

  try {
    await call('POST', '/api/cash/session/close', { reason: 'manual' })
  } catch {}

  console.log(`\nResumen: ${printed} impresos, ${failed} con error.`)
}

main().catch((error) => {
  console.error(`Fallo: ${error.message}`)
  process.exitCode = 1
})
