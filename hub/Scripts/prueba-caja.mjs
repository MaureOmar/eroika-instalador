#!/usr/bin/env node
'use strict'

/**
 * Prueba integral del ciclo de caja.
 *
 * Levanta un hub aislado (archivo de datos temporal) y verifica los scenarios
 * obligatorios: apertura, venta, venta seguida, recarga del proceso,
 * vencimiento de 3 horas, cobro con caja vencida y apertura de una caja nueva.
 *
 *   node Scripts/prueba-caja.mjs
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const { JsonStore } = require(path.join(ROOT, 'src/db'))
const { createHubService } = require(path.join(ROOT, 'src/service'))
const { createServer } = require(path.join(ROOT, 'src/server'))

const THREE_HOURS_MS = 3 * 60 * 60 * 1000
const checks = []

function check(label, condition, extra = '') {
  checks.push({ label, ok: Boolean(condition) })
  const mark = condition ? 'OK   ' : 'FALLA'
  console.log(`${mark} ${label}${extra ? `  (${extra})` : ''}`)
}

const printingService = {
  status: async () => ({ printer: 'POS-80C', available: true, transport: 'usb-direct', device: '/dev/usb/lp1' }),
  printSale: async (receiptNumber) => ({ ok: true, receiptNumber, latencyMs: 400 }),
  printTest: async () => ({ ok: true }),
  printDiagnostic: async () => ({ ok: true })
}

async function boot(dataFile) {
  const store = new JsonStore(dataFile).init()
  const service = createHubService(store)
  const server = createServer({ store, printingService })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { server, base: `http://127.0.0.1:${server.address().port}` }
}

async function call(base, method, route, body) {
  const response = await fetch(`${base}${route}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined
  })
  const payload = await response.json().catch(() => null)
  return { status: response.status, payload }
}

function saleBody(client) {
  return {
    client,
    paymentMethod: 'efectivo',
    saleType: 'retail',
    items: [{ productId: 1, quantity: 1 }]
  }
}

async function main() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'eroika-caja-'))
  const dataFile = path.join(directory, 'db.json')
  console.log(`=== EROika · prueba de caja (archivo aislado: ${dataFile}) ===\n`)

  try {
    let { server, base } = await boot(dataFile)

    const opened = await call(base, 'POST', '/api/cash/session/open', {
      cashier: 'Sofía M.',
      branch: 1,
      initialBalance: 5000
    })
    check('apertura de caja', opened.status === 201 && opened.payload.session.status === 'open')
    const sessionId = opened.payload.session.id
    check(
      'vencimiento persistido a 3 horas',
      new Date(opened.payload.session.expiresAt) - new Date(opened.payload.session.openedAt) === THREE_HOURS_MS,
      opened.payload.session.expiresAt
    )
    check('política de 3 horas publicada por el hub', opened.payload.policy?.durationMs === THREE_HOURS_MS)

    let firstSale
    for (let index = 1; index <= 10; index += 1) {
      const sale = await call(base, 'POST', '/api/sales', saleBody(`Cliente ${index}`))
      if (index === 1) firstSale = sale
      if (sale.status !== 201) {
        check(`venta ${index}`, false, JSON.stringify(sale.payload))
        break
      }
    }
    check('10 ventas consecutivas con la misma caja', Boolean(firstSale) && firstSale.status === 201)

    const printed = await call(base, 'POST', '/api/printing/tickets', {
      receiptNumber: firstSale.payload.sale.receiptNumber
    })
    check('impresión del ticket', printed.status === 201)

    let summary = (await call(base, 'GET', '/api/cash/session')).payload
    check('la caja sigue abierta tras vender e imprimir', summary.session?.id === sessionId && summary.session.status === 'open')
    check('cajero y sucursal preservados', summary.session.cashier === 'Sofía M.' && summary.session.branch === 1)
    check('monto inicial inalterado', summary.session.initialBalance === 5000)
    check('10 ventas contabilizadas', summary.cantidadVentas === 10)

    const timeout = (await call(base, 'POST', '/api/cash/session/close', { reason: 'timeout' })).payload
    check('el cierre por vencimiento ignora una caja vigente', timeout.closed === false && timeout.session.status === 'open')

    await new Promise((resolve) => server.close(resolve))

    ;({ server, base } = await boot(dataFile))
    summary = (await call(base, 'GET', '/api/cash/session')).payload
    check('sesión persistente tras reiniciar el proceso', summary.session?.id === sessionId && summary.cantidadVentas === 10)
    const saleAfterReload = await call(base, 'POST', '/api/sales', saleBody('Cliente post recarga'))
    check('venta después de recargar', saleAfterReload.status === 201 && saleAfterReload.payload.sale.sessionId === sessionId)
    await new Promise((resolve) => server.close(resolve))

    const state = JSON.parse(fs.readFileSync(dataFile, 'utf8'))
    const target = state.cashSessions.find((session) => session.id === sessionId)
    target.openedAt = new Date(Date.now() - THREE_HOURS_MS - 1000).toISOString()
    target.expiresAt = new Date(Date.now() - 1000).toISOString()
    fs.writeFileSync(dataFile, JSON.stringify(state, null, 2))

    ;({ server, base } = await boot(dataFile))
    const rejected = await call(base, 'POST', '/api/sales', saleBody('Cliente con caja vencida'))
    check('cobro rechazado con caja vencida', rejected.status >= 400, rejected.payload?.errors?.session)
    const reopened = await call(base, 'POST', '/api/cash/session/open', {
      cashier: 'Sofía M.',
      branch: 1,
      initialBalance: 5000
    })
    check('apertura de una caja nueva tras vencer', reopened.status === 201 && reopened.payload.session.id !== sessionId)
    const saleAfterReopen = await call(base, 'POST', '/api/sales', saleBody('Cliente con caja nueva'))
    check('venta con la caja nueva', saleAfterReopen.status === 201)
    await new Promise((resolve) => server.close(resolve))
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }

  const failed = checks.filter((entry) => !entry.ok)
  console.log(`\n${checks.length - failed.length}/${checks.length} verificaciones correctas`)
  if (failed.length) {
    console.log('Fallaron:')
    for (const entry of failed) console.log(`  - ${entry.label}`)
    process.exitCode = 1
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
