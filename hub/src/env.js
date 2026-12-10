'use strict'

const fs = require('node:fs')
const path = require('node:path')

/**
 * Lee un archivo `.env` simple (KEY=VALUE, comillas opcionales, `#` comments).
 * No reemplaza variables ya definidas en el entorno.
 */
function parseEnvFile(content) {
  const values = {}
  for (const rawLine of String(content ?? '').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const index = line.indexOf('=')
    if (index <= 0) continue
    const key = line.slice(0, index).trim()
    let value = line.slice(index + 1).trim()
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1)
    }
    values[key] = value
  }
  return values
}

function defaultEnvPath() {
  return path.join(__dirname, '..', '.env')
}

/**
 * Relee el archivo `.env` desde disco. No toca el entorno: sirve para leer la
 * configuración viva sin reiniciar el proceso.
 */
function readEnvFile(filePath = defaultEnvPath()) {
  try {
    if (!fs.existsSync(filePath)) return {}
    return parseEnvFile(fs.readFileSync(filePath, 'utf8'))
  } catch {
    return {}
  }
}

function loadEnvFile(filePath = defaultEnvPath()) {
  try {
    if (!fs.existsSync(filePath)) return {}
    const values = parseEnvFile(fs.readFileSync(filePath, 'utf8'))
    for (const [key, value] of Object.entries(values)) {
      if (process.env[key] === undefined) process.env[key] = value
    }
    return values
  } catch {
    return {}
  }
}

/**
 * Configuración vigente: el `.env` de esa PC manda sobre los valores que el
 * proceso cargó al arrancar, y las variables que el `.env` no define se
 * respetan. Así, cambiar el `.env` (por ejemplo la clave de Supabase) surte
 * efecto en la siguiente impresión sin reiniciar el hub.
 */
function currentEnv(filePath = defaultEnvPath()) {
  const merged = { ...process.env }
  for (const [key, value] of Object.entries(readEnvFile(filePath))) {
    merged[key] = value
  }
  return merged
}

module.exports = { parseEnvFile, loadEnvFile, readEnvFile, currentEnv }
