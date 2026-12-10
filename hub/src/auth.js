'use strict'

/**
 * Autenticacion de los propietarios del comercio.
 *
 * La contraseña NUNCA viaja al frontend ni se guarda en el navegador: el hub
 * guarda un hash con sal por perfil y valida la contraseña en el servidor.
 *
 * - Derivacion: scrypt (node:crypto) con sal aleatoria de 16 bytes.
 * - Formato guardado: `scrypt$<sal-hex>$<hash-hex>`.
 * - La comparacion es en tiempo constante (timingSafeEqual).
 *
 * Para cambiar la contraseña de un perfil:
 *   node scripts/hash-password.js "NUEVA CONTRASEÑA"
 * y copiar el hash impreso en este archivo. El texto plano no queda guardado.
 */

const crypto = require('node:crypto')

const SCRYPT_KEYLEN = 64
const SCRYPT_OPTIONS = { N: 16384, r: 8, p: 1 }

/** Perfiles de acceso. `passwordHash` nunca sale del hub. */
const OWNERS = [
  {
    id: 'owner-1',
    name: 'Propietario 1',
    initials: 'P1',
    role: 'Administración',
    accent: 'rose',
    passwordHash: 'scrypt$5d6a30864900bb96446113d39682ecca$ac93d0349ef5df81695cb8d09a7649606be5a2f2b74bf8d6e1b341099120ce25f3044ea861479e3a6d0b6cef8bb0d5b7d8afbf92c0b81a8628336789b778f217'
  },
  {
    id: 'owner-2',
    name: 'Propietario 2',
    initials: 'P2',
    role: 'Administración',
    accent: 'indigo',
    passwordHash: 'scrypt$e6facb0cb29b96bfcade3e9b1b550dcb$73045a8a48f8f1eb54d07b5d349b9a8127907d2961ec8f37b9129037ebe2df45dcd75ab55009b8b17c3336b6b2e4b64a50639c0dd8658677522500c73394e342'
  }
]

/** Deriva el hash de una contraseña con su sal. */
function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const derived = crypto.scryptSync(String(password ?? ''), salt, SCRYPT_KEYLEN, SCRYPT_OPTIONS)
  return `scrypt$${salt}$${derived.toString('hex')}`
}

/** Compara un hash guardado contra una contraseña en tiempo constante. */
function verifyHash(password, stored) {
  const parts = String(stored ?? '').split('$')
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false
  const [, salt, expectedHex] = parts
  let expected
  try {
    expected = Buffer.from(expectedHex, 'hex')
  } catch {
    return false
  }
  if (expected.length !== SCRYPT_KEYLEN) return false
  const derived = crypto.scryptSync(String(password ?? ''), salt, SCRYPT_KEYLEN, SCRYPT_OPTIONS)
  return crypto.timingSafeEqual(derived, expected)
}

/** Lista publica de perfiles: sin hash ni datos sensibles. */
function listOwners() {
  return OWNERS.map((owner) => ({
    id: owner.id,
    name: owner.name,
    initials: owner.initials,
    role: owner.role,
    accent: owner.accent
  }))
}

/**
 * Valida las credenciales en el servidor.
 * Devuelve el perfil publico o null si el perfil o la contraseña no coinciden.
 */
function authenticate(ownerId, password) {
  const owner = OWNERS.find((item) => item.id === ownerId)
  if (!owner) return null
  if (!String(password ?? '')) return null
  if (!verifyHash(password, owner.passwordHash)) return null
  return {
    id: owner.id,
    name: owner.name,
    initials: owner.initials,
    role: owner.role,
    accent: owner.accent
  }
}

module.exports = { OWNERS, listOwners, authenticate, hashPassword, verifyHash }
