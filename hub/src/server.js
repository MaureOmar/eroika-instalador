'use strict'

const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')
const { JsonStore } = require('./db')
const { HttpError, createHubService } = require('./service')
const { authenticate, listOwners } = require('./auth')
const { createPrintingService } = require('./printing')
const { serveStaticApp } = require('./static')
const { fetchSaleFromSupabase, readSupabaseConfig } = require('./supabase')
const { loadEnvFile } = require('./env')

loadEnvFile()

const HOST = process.env.HOST || '127.0.0.1'
const PORT = Number(process.env.PORT) || 8787
const APP_DIR = process.env.EROIKA_APP_DIR || null
const STOCK_DIR = process.env.EROIKA_STOCK_DIR || null
/**
 * El modo demo expone una API local (productos, ventas, caja) sobre
 * `data/demo-db.json`. El punto de venta NO la usa: los datos viven en
 * Supabase y el hub es solo un puente de impresión. Se habilita de forma
 * explícita para la herramienta de prueba `Scripts/prueba-*.mjs`.
 */
function demoApiEnabled() {
  return process.env.EROIKA_DEMO_API === '1'
}
const BODY_LIMIT = 1024 * 1024
function applyCors(req, res) {
  const origin = req.headers.origin
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin)
    res.setHeader('Vary', 'Origin')
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization')
}

function readBearerToken(req) {
  const header = String(req.headers.authorization ?? '').trim()
  if (!header.toLowerCase().startsWith('bearer ')) return null
  const token = header.slice(7).trim()
  return token || null
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body)
  })
  res.end(body)
}

function sendError(res, error) {
  if (error instanceof HttpError) {
    sendJson(res, error.status, { ok: false, errors: error.errors })
    return
  }
  sendJson(res, 500, { ok: false, errors: { general: 'Error interno del hub local.' } })
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > BODY_LIMIT) {
        reject(new HttpError(413, { body: 'El cuerpo de la solicitud es demasiado grande.' }))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (!chunks.length) {
        resolve({})
        return
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        reject(new HttpError(400, { body: 'JSON inválido.' }))
      }
    })
    req.on('error', reject)
  })
}

function parseItems(value) {
  if (!value) return []
  if (Array.isArray(value)) return value
  try {
    const parsed = JSON.parse(String(value))
    return Array.isArray(parsed) ? parsed : []
  } catch {
    throw new HttpError(400, { items: 'El formato de productos es inválido.' })
  }
}

function createRequestHandler(service, printingService, options = {}) {
  const appDir = options.appDir ?? APP_DIR
  const stockDir = options.stockDir ?? STOCK_DIR
  return async (req, res) => {
    applyCors(req, res)
    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }

    const url = new URL(req.url, `http://${HOST}:${PORT}`)
    const pathname = url.pathname
    const rawRoute = pathname.replace(/\/+$/, '') || '/'
    const route = rawRoute.startsWith('/demo-api')
      ? rawRoute.replace(/^\/demo-api/, '') || '/'
      : rawRoute
    const method = req.method
    const query = Object.fromEntries(url.searchParams.entries())

    try {
      if (method === 'GET' && pathname === '/app') {
        res.writeHead(302, { Location: '/app/' })
        res.end()
        return
      }
      if (method === 'GET' && pathname === '/stock') {
        res.writeHead(302, { Location: '/stock/' })
        res.end()
        return
      }
      if (demoApiEnabled()) {
        if (method === 'GET' && route === '/api/auth/owners') {
          sendJson(res, 200, listOwners())
          return
        }
        if (method === 'POST' && route === '/api/auth/login') {
          const body = await readBody(req)
          const owner = authenticate(body.ownerId, body.password)
          if (!owner) {
            throw new HttpError(401, { password: 'Contraseña incorrecta.' })
          }
          sendJson(res, 200, owner)
          return
        }
      }
      if (method === 'GET' && route === '/api/health') {
        sendJson(res, 200, service.health())
        return
      }
      if (method === 'GET' && route === '/api/printing/status') {
        const status = await printingService.status({ accessToken: readBearerToken(req) })
        sendJson(res, 200, { ...status, supabase: { configured: readSupabaseConfig().configured } })
        return
      }
      if (method === 'POST' && route === '/api/printing/tickets') {
        const body = await readBody(req)
        sendJson(res, 201, await printingService.printSale(body.receiptNumber, {
          saleId: body.saleId ?? null,
          accessToken: readBearerToken(req)
        }))
        return
      }
      if (method === 'POST' && route === '/api/printing/test') {
        sendJson(res, 201, await printingService.printTest())
        return
      }
      if (method === 'POST' && route === '/api/printing/diagnostico') {
        sendJson(res, 201, await printingService.printDiagnostic())
        return
      }
      // Rutas del modo demo (base local). Retiradas por defecto: el punto de
      // venta no las usa. Ver EROIKA_DEMO_API.
      if (demoApiEnabled()) {
      if (method === 'GET' && route === '/api/products') {
        sendJson(res, 200, service.listProducts())
        return
      }
      if (method === 'POST' && route === '/api/products') {
        sendJson(res, 201, service.createProduct(await readBody(req)))
        return
      }
      if (method === 'POST' && route === '/api/products/prices-bulk') {
        sendJson(res, 200, service.bulkPrices(await readBody(req)))
        return
      }
      if (method === 'GET' && route === '/api/products/categories') {
        sendJson(res, 200, service.categories())
        return
      }
      if (method === 'GET' && route === '/api/products/code') {
        sendJson(res, 200, service.findByCode(query.code))
        return
      }
      if (method === 'GET' && route === '/api/products/barcode') {
        sendJson(res, 200, service.findByBarcode(query.code))
        return
      }
      if (route.startsWith('/api/products/')) {
        const identifier = decodeURIComponent(route.slice('/api/products/'.length))
        if (method === 'GET') {
          sendJson(res, 200, service.getProduct(identifier))
          return
        }
        if (method === 'PATCH') {
          sendJson(res, 200, service.updateProduct(identifier, await readBody(req)))
          return
        }
        if (method === 'DELETE') {
          sendJson(res, 200, service.deleteProduct(identifier))
          return
        }
      }
      if (method === 'GET' && route === '/api/inventory/stock') {
        sendJson(res, 200, service.checkStock(parseItems(query.items)))
        return
      }
      if (method === 'GET' && route === '/api/sales') {
        sendJson(res, 200, service.listSales(query))
        return
      }
      if (method === 'POST' && route === '/api/sales') {
        sendJson(res, 201, service.createSale(await readBody(req)))
        return
      }
      if (method === 'GET' && route === '/api/sales/ranking') {
        sendJson(res, 200, service.ranking())
        return
      }
      if (method === 'GET' && route === '/api/inventory-movements') {
        sendJson(res, 200, service.inventoryMovements(query))
        return
      }
      if (method === 'GET' && route === '/api/operators') {
        sendJson(res, 200, service.operators())
        return
      }
      if (method === 'GET' && route === '/api/cash/session') {
        sendJson(res, 200, service.getCashSession())
        return
      }
      if (method === 'POST' && route === '/api/cash/session/open') {
        sendJson(res, 201, service.openCashSession(await readBody(req)))
        return
      }
      if (method === 'POST' && route === '/api/cash/session/close') {
        sendJson(res, 200, service.closeCashSession(await readBody(req)))
        return
      }
      if (method === 'GET' && route === '/api/cash/movements') {
        sendJson(res, 200, service.listCashMovements(query))
        return
      }
      if (method === 'POST' && route === '/api/cash/movements') {
        sendJson(res, 201, service.createCashMovement(await readBody(req)))
        return
      }
      if (method === 'GET' && route === '/api/dashboard') {
        sendJson(res, 200, service.dashboard())
        return
      }
      if (method === 'POST' && route === '/api/demo/reset') {
        sendJson(res, 200, service.reset())
        return
      }
      }
      if (method === 'GET' && pathname.startsWith('/app/')) {
        if (serveStaticApp(appDir, pathname.slice('/app/'.length), res, { basePath: '/app/' })) return
      }
      if (method === 'GET' && pathname.startsWith('/stock/')) {
        if (serveStaticApp(stockDir, pathname.slice('/stock/'.length), res, { basePath: '/stock/' })) return
      }
      if (method === 'GET' && !pathname.startsWith('/api/')) {
        if (serveStaticApp(appDir, pathname.slice(1), res)) return
      }
      throw new HttpError(404, { route: 'Ruta no encontrada.' })
    } catch (error) {
      sendError(res, error)
    }
  }
}

function createServer(options = {}) {
  const dataFile = options.dataFile || process.env.EROIKA_DATA_FILE || path.join(__dirname, '..', 'data', 'demo-db.json')
  const store = options.store || new JsonStore(dataFile).init()
  const service = createHubService(store)
  const resolveSale = options.resolveSale || (async ({ saleId, accessToken }) => {
    const config = readSupabaseConfig()
    if (!config.configured) {
      process.stdout.write('[impresora] El hub no tiene configurado Supabase: falta SUPABASE_URL o SUPABASE_ANON_KEY en el .env\n')
      throw new HttpError(503, {
        receiptNumber: 'El hub local no tiene configurado el acceso a Supabase. Revisá SUPABASE_URL y SUPABASE_ANON_KEY en el archivo .env del hub.'
      })
    }
    if (!saleId) {
      throw new HttpError(400, {
        receiptNumber: 'Falta el identificador de la venta: no se puede imprimir el remito.'
      })
    }
    if (!accessToken) {
      throw new HttpError(401, {
        receiptNumber: 'La sesión no está iniciada: iniciá sesión en la app para imprimir el remito.'
      })
    }
    try {
      return await fetchSaleFromSupabase({ saleId, accessToken })
    } catch (error) {
      process.stdout.write(`[impresora] Supabase no devolvió la venta: ${error.message}\n`)
      throw new HttpError(502, {
        receiptNumber: `Supabase no devolvió la venta: ${error.message}`
      })
    }
  })
  const printingService = options.printingService || createPrintingService({ store, resolveSale })
  const server = http.createServer(createRequestHandler(service, printingService, {
    appDir: options.appDir,
    stockDir: options.stockDir
  }))
  server.hubStore = store
  server.hubService = service
  server.printingService = printingService
  return server
}

if (require.main === module) {
  const dataDir = process.env.EROIKA_DATA_DIR
    ? path.resolve(process.env.EROIKA_DATA_DIR)
    : path.join(__dirname, '..', 'data')
  const pidFile = path.join(dataDir, 'hub.pid')
  const logFile = path.join(dataDir, 'hub.log')

  /** Deja rastro en archivo: el hub puede correr sin ventana en Windows. */
  function registrar(texto) {
    const linea = `[${new Date().toISOString()}] ${texto}\n`
    process.stdout.write(linea)
    try {
      fs.mkdirSync(dataDir, { recursive: true })
      try {
        const { size } = fs.statSync(logFile)
        // Rotacion simple: el hub corre indefinidamente y no debe crecer sin fin.
        if (size > 1024 * 1024) fs.renameSync(logFile, `${logFile}.1`)
      } catch {}
      fs.appendFileSync(logFile, linea)
    } catch {}
  }

  const server = createServer()
  server.on('error', (error) => {
    if (error.code === 'EADDRINUSE') {
      registrar(`Ya hay un hub de EROika escuchando en ${HOST}:${PORT}. No se inicia otro.`)
      process.exit(0)
    }
    registrar(`El hub no pudo iniciar: ${error.message}`)
    process.exit(1)
  })

  server.listen(PORT, HOST, async () => {
    try {
      fs.mkdirSync(dataDir, { recursive: true })
      fs.writeFileSync(pidFile, String(process.pid))
    } catch {}
    registrar(`EROika Local Hub · puente de impresión · http://${HOST}:${PORT} · pid ${process.pid}`)
    try {
      const printer = await server.printingService.status()
      registrar(`Impresora: ${printer.printer} · ${printer.transport} · ${printer.device ?? 'sin dispositivo'} · ${printer.available ? 'lista' : 'NO disponible'}`)
      if (printer.hint) registrar(`  ${printer.hint}`)
    } catch {}
  })

  /**
   * Solo borra el PID propio: si arranca una segunda instancia (EADDRINUSE)
   * no debe dejar sin PID al hub que ya estaba vivo.
   */
  function liberarPid() {
    try {
      if (fs.readFileSync(pidFile, 'utf8').trim() === String(process.pid)) fs.unlinkSync(pidFile)
    } catch {}
  }

  const limpiar = () => {
    liberarPid()
    process.exit(0)
  }
  process.on('SIGINT', limpiar)
  process.on('SIGTERM', limpiar)
  process.on('exit', liberarPid)
}

module.exports = { createServer, createRequestHandler }
