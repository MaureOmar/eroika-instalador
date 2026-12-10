'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createServer } = require('../src/server')

function createStaticApp() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'eroika-static-'))
  fs.mkdirSync(path.join(directory, 'assets'))
  fs.writeFileSync(
    path.join(directory, 'index.html'),
    '<!doctype html><title>EROika</title><div id="root"></div>' +
    '<script type="module" src="/assets/app.js"></script>' +
    '<link rel="icon" href="/icon.svg">'
  )
  fs.writeFileSync(path.join(directory, 'assets', 'app.js'), 'console.log("eroika")')
  fs.writeFileSync(path.join(directory, 'icon.svg'), '<svg></svg>')
  return directory
}

async function withServer(options, run) {
  const server = createServer(options)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  try {
    await run(`http://127.0.0.1:${port}`)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
}

test('sirve la app compilada en la raíz con fallback a index.html', async () => {
  const appDir = createStaticApp()
  await withServer({ appDir }, async (baseUrl) => {
    const indexResponse = await fetch(`${baseUrl}/`)
    assert.equal(indexResponse.status, 200)
    assert.equal(indexResponse.headers.get('content-type'), 'text/html; charset=utf-8')
    assert.ok((await indexResponse.text()).includes('id="root"'))

    const assetResponse = await fetch(`${baseUrl}/assets/app.js`)
    assert.equal(assetResponse.status, 200)
    assert.equal(assetResponse.headers.get('content-type'), 'text/javascript; charset=utf-8')

    const spaResponse = await fetch(`${baseUrl}/ventas/123`)
    assert.equal(spaResponse.status, 200)
    assert.ok((await spaResponse.text()).includes('id="root"'))
  })
  fs.rmSync(appDir, { recursive: true, force: true })
})

test('sirve la app compilada en /app con las rutas reescritas', async () => {
  const appDir = createStaticApp()
  await withServer({ appDir }, async (baseUrl) => {
    const redirect = await fetch(`${baseUrl}/app`, { redirect: 'manual' })
    assert.equal(redirect.status, 302)
    assert.equal(redirect.headers.get('location'), '/app/')

    const response = await fetch(`${baseUrl}/app/`)
    assert.equal(response.status, 200)
    const html = await response.text()
    assert.ok(html.includes('src="/app/assets/app.js"'), 'los assets deben apuntar a /app/')
    assert.ok(html.includes('href="/app/icon.svg"'))

    const assetResponse = await fetch(`${baseUrl}/app/assets/app.js`)
    assert.equal(assetResponse.status, 200)
  })
  fs.rmSync(appDir, { recursive: true, force: true })
})

test('el alias /demo-api sirve la API del hub', async () => {
  await withServer({}, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/demo-api/api/health`)
    assert.equal(response.status, 200)
    const payload = await response.json()
    assert.equal(payload.ok, true)
  })
})

test('la app de Stock se sirve en /stock con sus rutas reescritas', async () => {
  const stockDir = createStaticApp()
  await withServer({ stockDir }, async (baseUrl) => {
    const redirect = await fetch(`${baseUrl}/stock`, { redirect: 'manual' })
    assert.equal(redirect.status, 302)
    assert.equal(redirect.headers.get('location'), '/stock/')

    const response = await fetch(`${baseUrl}/stock/`)
    assert.equal(response.status, 200)
    const html = await response.text()
    assert.ok(html.includes('src="/stock/assets/app.js"'))
    assert.ok(html.includes('href="/stock/icon.svg"'))
  })
  fs.rmSync(stockDir, { recursive: true, force: true })
})

test('sin app configurada responde 404 en vez de romper', async () => {
  await withServer({}, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/app/`)
    assert.equal(response.status, 404)
  })
})
