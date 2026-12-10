'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createPrintingService } = require('../src/printing')

function jwt(payload) {
  const enc = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url')
  return `${enc({ alg: 'HS256', typ: 'JWT' })}.${enc(payload)}.firma`
}

function crearServicio(overrides = {}) {
  return createPrintingService({
    transport: 'local',
    waitForPrint: false,
    writeDevice: () => {},
    resolveDevice: () => overrides.device ?? {
      path: 'Xprinter XP-80 (POS-80C)',
      writable: true,
      reason: 'ok',
      identity: null
    },
    detectUsbDevice: () => overrides.usb ?? {
      present: true,
      name: 'Xprinter XP-80 (POS-80C)',
      driverBound: true
    },
    platform: 'win32',
    runPowerShell: () => '[]',
    ...overrides
  })
}

test('estado ready cuando la impresora está disponible', async () => {
  const estado = await crearServicio().status()
  assert.equal(estado.state, 'ready')
  assert.equal(estado.available, true)
})

test('estado no-printer cuando no hay impresora', async () => {
  const estado = await crearServicio({
    device: { path: null, writable: false, reason: 'not-found', identity: null }
  }).status()
  assert.equal(estado.state, 'no-printer')
})

test('estado printer-offline cuando está instalada pero no disponible', async () => {
  const estado = await crearServicio({
    device: { path: 'Xprinter XP-80 (POS-80C)', writable: false, reason: 'permission', identity: null }
  }).status()
  assert.equal(estado.state, 'printer-offline')
})

test('estado degraded cuando el USB está pero sin cola instalada', async () => {
  const estado = await crearServicio({
    device: { path: null, writable: false, reason: 'not-found', identity: null },
    usb: { present: true, name: 'Xprinter XP-80 (POS-80C)', driverBound: false }
  }).status()
  assert.equal(estado.state, 'degraded')
})

test('autenticación: missing sin token y expired con token vencido', async () => {
  const servicio = crearServicio()
  assert.deepEqual(await servicio.status().then((s) => s.auth), { state: 'missing' })

  const vencido = jwt({ exp: Math.floor(Date.now() / 1000) - 60 })
  assert.deepEqual(await servicio.status({ accessToken: vencido }).then((s) => s.auth), { state: 'expired' })

  assert.deepEqual(await servicio.status({ accessToken: 'no-es-un-jwt' }).then((s) => s.auth), { state: 'invalid' })
})

test('autenticación: ok cuando Supabase acepta el token', async () => {
  const original = globalThis.fetch
  globalThis.fetch = async () => ({ ok: true, status: 200 })
  try {
    const valido = jwt({ exp: Math.floor(Date.now() / 1000) + 600, sub: 'u-1' })
    const estado = await crearServicio().status({ accessToken: valido })
    assert.equal(estado.auth.state, 'ok')
  } finally {
    globalThis.fetch = original
  }
})

test('autenticación: invalid cuando Supabase rechaza el token', async () => {
  const original = globalThis.fetch
  globalThis.fetch = async () => ({ ok: false, status: 401 })
  try {
    const valido = jwt({ exp: Math.floor(Date.now() / 1000) + 600, sub: 'u-1' })
    const estado = await crearServicio().status({ accessToken: valido })
    assert.equal(estado.auth.state, 'invalid')
  } finally {
    globalThis.fetch = original
  }
})

test('el estado no expone operarios, sucursales ni rutas internas', async () => {
  const original = globalThis.fetch
  globalThis.fetch = async () => ({ ok: true, status: 200 })
  try {
    const valido = jwt({ exp: Math.floor(Date.now() / 1000) + 600, sub: 'u-1', email: 'ana@eroika.com' })
    const estado = await crearServicio().status({ accessToken: valido })
    const crudo = JSON.stringify(estado)
    for (const sensible of ['ana@eroika.com', 'Sucursal', 'C:\\EROika', '/opt/eroika', 'operator', 'branchId']) {
      assert.ok(!crudo.includes(sensible), `no debe exponer ${sensible}`)
    }
    assert.deepEqual(Object.keys(estado.auth), ['state'])
  } finally {
    globalThis.fetch = original
  }
})

test('el health del hub tampoco expone rutas ni nombres', async () => {
  const { createHubService } = require('../src/service')
  const { JsonStore } = require('../src/db')
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'eroika-health-'))
  const store = new JsonStore(path.join(directory, 'demo-db.json')).init()
  const health = createHubService(store).health()
  const crudo = JSON.stringify(health)
  assert.ok(health.ok)
  assert.equal(health.role, 'print-bridge')
  assert.ok(health.version)
  for (const sensible of ['C:\\EROika', '/opt/eroika', 'ana@', 'Sucursal']) {
    assert.ok(!crudo.includes(sensible), `no debe exponer ${sensible}`)
  }
  fs.rmSync(directory, { recursive: true, force: true })
})