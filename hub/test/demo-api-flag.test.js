'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const os = require('node:os')
const path = require('node:path')
const fs = require('node:fs')
const { JsonStore } = require('../src/db')
const { createPrintingService } = require('../src/printing')
const { createServer } = require('../src/server')

async function conServidor(configuracion, fn) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'eroika-flag-'))
  const store = new JsonStore(path.join(directory, 'demo-db.json')).init()
  const server = createServer({
    dataFile: path.join(directory, 'demo-db.json'),
    store,
    printingService: createPrintingService({ store, transport: 'local' })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    await fn(base)
  } finally {
    await new Promise((resolve) => server.close(resolve))
    fs.rmSync(directory, { recursive: true, force: true })
    for (const clave of Object.keys(configuracion)) {
      if (configuracion[clave] === undefined) delete process.env[clave]
      else process.env[clave] = configuracion[clave]
    }
  }
}

test('sin EROIKA_DEMO_API el hub NO expone la base local', async () => {
  const previo = process.env.EROIKA_DEMO_API
  delete process.env.EROIKA_DEMO_API
  await conServidor({ EROIKA_DEMO_API: previo }, async (base) => {
    for (const ruta of ['/api/products', '/api/sales', '/api/cash/session', '/api/dashboard', '/api/demo/reset']) {
      const respuesta = await fetch(`${base}${ruta}`)
      assert.equal(respuesta.status, 404, `${ruta} debe estar retirada`)
    }
    // El puente de impresión y el estado siguen disponibles.
    const health = await fetch(`${base}/api/health`)
    assert.equal(health.status, 200)
    const estado = await fetch(`${base}/api/printing/status`)
    assert.equal(estado.status, 200)
  })
})

test('con EROIKA_DEMO_API=1 vuelve el modo demo (herramienta de prueba)', async () => {
  const previo = process.env.EROIKA_DEMO_API
  process.env.EROIKA_DEMO_API = '1'
  await conServidor({ EROIKA_DEMO_API: previo }, async (base) => {
    const respuesta = await fetch(`${base}/api/products`)
    assert.equal(respuesta.status, 200)
  })
})

test('el health identifica al servicio sin datos sensibles', async () => {
  const previo = process.env.EROIKA_DEMO_API
  delete process.env.EROIKA_DEMO_API
  await conServidor({ EROIKA_DEMO_API: previo }, async (base) => {
    const { ok, role, service, version, startedAt } = await (await fetch(`${base}/api/health`)).json()
    assert.equal(ok, true)
    assert.equal(role, 'print-bridge')
    assert.equal(service, 'eroika-local-hub')
    assert.ok(version, 'debe informar su versión')
    assert.ok(startedAt, 'debe informar cuándo arrancó')
  })
})