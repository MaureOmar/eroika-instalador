'use strict'

// Estas pruebas cubren el modo demo del hub (API local sobre demo-db.json).
// El punto de venta no usa esas rutas: se habilitan solo para verificarlas.
process.env.EROIKA_DEMO_API = '1'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { authenticate, hashPassword, listOwners, verifyHash } = require('../src/auth')
const { createServer } = require('../src/server')

function createContext() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'eroika-auth-'))
  const store = new (require('../src/db').JsonStore)(path.join(directory, 'db.json')).init()
  const server = createServer({ store })
  return { directory, server }
}

test('la contraseña se valida con hash y sal, no en texto plano', () => {
  const hash = hashPassword('ERoika')
  assert.match(hash, /^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/)
  assert.equal(verifyHash('ERoika', hash), true)
  assert.equal(verifyHash('eroika', hash), false)
  assert.equal(verifyHash('', hash), false)
  assert.equal(hash.includes('ERoika'), false)
})

test('la misma contraseña genera hashes distintos por la sal', () => {
  const first = hashPassword('ERoika')
  const second = hashPassword('ERoika')
  assert.notEqual(first, second)
  assert.equal(verifyHash('ERoika', first), true)
  assert.equal(verifyHash('ERoika', second), true)
})

test('los perfiles públicos no exponen el hash', () => {
  const owners = listOwners()
  assert.equal(owners.length, 2)
  owners.forEach((owner) => {
    assert.equal(owner.passwordHash, undefined)
    assert.equal(owner.password, undefined)
    assert.ok(owner.id && owner.name && owner.initials)
  })
})

test('la contraseña de acceso es ERoika para ambos perfiles', () => {
  const first = authenticate('owner-1', 'ERoika')
  const second = authenticate('owner-2', 'ERoika')
  assert.equal(first.id, 'owner-1')
  assert.equal(second.id, 'owner-2')
  assert.equal(authenticate('owner-1', 'eroika'), null)
  assert.equal(authenticate('owner-1', ''), null)
  assert.equal(authenticate('owner-9', 'ERoika'), null)
})

test('el hub expone los perfiles y valida el acceso por HTTP', async () => {
  const { directory, server } = createContext()
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`

  try {
    const ownersResponse = await fetch(`${base}/api/auth/owners`)
    assert.equal(ownersResponse.status, 200)
    const owners = await ownersResponse.json()
    assert.equal(owners.length, 2)
    assert.equal(JSON.stringify(owners).includes('scrypt'), false)

    const login = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ownerId: 'owner-1', password: 'ERoika' })
    })
    assert.equal(login.status, 200)
    const profile = await login.json()
    assert.equal(profile.id, 'owner-1')
    assert.equal(profile.password, undefined)
    assert.equal(profile.passwordHash, undefined)

    const wrong = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ownerId: 'owner-1', password: 'malaclave' })
    })
    assert.equal(wrong.status, 401)
    const wrongPayload = await wrong.json()
    assert.equal(wrongPayload.ok, false)
    assert.match(wrongPayload.errors.password, /incorrecta/i)
  } finally {
    await new Promise((resolve) => server.close(resolve))
    fs.rmSync(directory, { recursive: true, force: true })
  }
})
