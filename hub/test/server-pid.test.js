'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawn } = require('node:child_process')

const SERVER = path.join(__dirname, '..', 'src', 'server.js')

function esperar(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function arrancarHub(puerto, dataDir) {
  const hijo = spawn(process.execPath, [SERVER], {
    env: {
      ...process.env,
      PORT: String(puerto),
      HOST: '127.0.0.1',
      EROIKA_DATA_DIR: dataDir,
      EROIKA_DATA_FILE: path.join(dataDir, 'db.json')
    },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  hijo.salida = ''
  hijo.stdout.on('data', (chunk) => { hijo.salida += chunk })
  hijo.stderr.on('data', (chunk) => { hijo.salida += chunk })
  return hijo
}

function esperarSalida(hijo, patron, ms = 6000) {
  return new Promise((resolve, reject) => {
    const limite = Date.now() + ms
    const ver = () => {
      if (patron.test(hijo.salida)) return resolve(true)
      if (hijo.exitCode !== null) return resolve(false)
      if (Date.now() > limite) return reject(new Error(`No apareció ${patron} en la salida: ${hijo.salida}`))
      setTimeout(ver, 50)
    }
    ver()
  })
}

test('el hub deja su PID en disco y lo limpia al salir', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eroika-pid-'))
  const puerto = 8800 + Math.floor(Math.random() * 120)
  const hijo = arrancarHub(puerto, dataDir)

  try {
    await esperarSalida(hijo, /pid \d+/)
    const pidFile = path.join(dataDir, 'hub.pid')
    assert.ok(fs.existsSync(pidFile), 'Debe dejar hub.pid')
    assert.equal(fs.readFileSync(pidFile, 'utf8').trim(), String(hijo.pid))

    hijo.kill('SIGTERM')
    await new Promise((resolve) => hijo.on('exit', resolve))
    await esperar(200)
    assert.ok(!fs.existsSync(pidFile), 'Al salir debe limpiar su PID')
  } finally {
    if (hijo.exitCode === null) hijo.kill('SIGKILL')
  }
})

test('la segunda instancia no roba el PID del hub que ya está vivo', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eroika-pid-'))
  const puerto = 8930 + Math.floor(Math.random() * 120)
  const primero = arrancarHub(puerto, dataDir)

  try {
    await esperarSalida(primero, /pid \d+/)
    const pidFile = path.join(dataDir, 'hub.pid')
    const pidVivo = fs.readFileSync(pidFile, 'utf8').trim()
    assert.equal(pidVivo, String(primero.pid))

    // Segunda instancia sobre el mismo puerto: debe negarse sin tocar nada.
    const segundo = arrancarHub(puerto, dataDir)
    await new Promise((resolve) => segundo.on('exit', resolve))
    assert.equal(segundo.exitCode, 0, 'Debe salir en silencio, no romperse')

    assert.ok(fs.existsSync(pidFile), 'El PID del hub vivo debe seguir en disco')
    assert.equal(fs.readFileSync(pidFile, 'utf8').trim(), pidVivo, 'No debe pisar el PID del hub vivo')

    // El hub original sigue respondiendo.
    const respuesta = await fetch(`http://127.0.0.1:${puerto}/api/health`)
    assert.equal(respuesta.status, 200)

    primero.kill('SIGTERM')
    await new Promise((resolve) => primero.on('exit', resolve))
    await esperar(200)
    assert.ok(!fs.existsSync(pidFile), 'Al morir el hub, se limpia su PID')
  } finally {
    if (primero.exitCode === null) primero.kill('SIGKILL')
  }
})

test('el hub registra su actividad en hub.log para cuando no hay ventana', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eroika-pid-'))
  const hijo = arrancarHub(9060 + Math.floor(Math.random() * 120), dataDir)

  try {
    await esperarSalida(hijo, /pid \d+/)
    const logFile = path.join(dataDir, 'hub.log')
    assert.ok(fs.existsSync(logFile), 'Debe dejar hub.log')
    const contenido = fs.readFileSync(logFile, 'utf8')
    assert.match(contenido, /EROika Local Hub/)
  } finally {
    hijo.kill('SIGTERM')
    await new Promise((resolve) => hijo.on('exit', resolve))
  }
})
