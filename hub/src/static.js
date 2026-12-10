'use strict'

const fs = require('node:fs')
const path = require('node:path')

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8'
}

function contentType(filePath) {
  return MIME_TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream'
}

function resolveWithin(root, requestPath) {
  const relative = decodeURIComponent(requestPath).replace(/^\/+/, '')
  const target = path.resolve(root, relative)
  const rootResolved = path.resolve(root)
  if (target !== rootResolved && !target.startsWith(`${rootResolved}${path.sep}`)) return null
  return target
}

function statFile(filePath) {
  try {
    const stats = fs.statSync(filePath)
    return stats.isFile() ? stats : null
  } catch {
    return null
  }
}

function sendFile(res, filePath, stats, options = {}) {
  if (options.basePath && path.basename(filePath) === 'index.html') {
    const html = fs.readFileSync(filePath, 'utf8')
    const rewritten = rewriteHtmlPaths(html, options.root, options.basePath)
    res.writeHead(200, {
      'Content-Type': contentType(filePath),
      'Content-Length': Buffer.byteLength(rewritten),
      'Cache-Control': 'no-cache'
    })
    res.end(rewritten)
    return
  }
  res.writeHead(200, {
    'Content-Type': contentType(filePath),
    'Content-Length': stats.size,
    'Cache-Control': filePath.endsWith('index.html') ? 'no-cache' : 'public, max-age=3600'
  })
  fs.createReadStream(filePath).pipe(res)
}

function rewriteHtmlPaths(html, root, basePath) {
  if (!basePath) return html
  return html.replace(/(\s(?:src|href)=["'])\/([^"']*)(["'])/g, (match, prefix, url, suffix) => {
    const separator = url.search(/[?#]/)
    const pathname = separator === -1 ? url : url.slice(0, separator)
    const tail = separator === -1 ? '' : url.slice(separator)
    if (!pathname || pathname === '/') return match
    if (!statFile(path.join(root, pathname))) return match
    return `${prefix}${basePath}${pathname.replace(/^\//, '')}${tail}${suffix}`
  })
}

function redirect(res, location) {
  res.writeHead(302, { Location: location })
  res.end()
}

function serveStaticApp(root, requestPath, res, options = {}) {
  if (!root) return false
  const rootResolved = path.resolve(root)
  if (!statFile(path.join(rootResolved, 'index.html'))) return false

  const target = resolveWithin(rootResolved, requestPath)
  if (!target) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('Ruta inválida')
    return true
  }

  const stats = statFile(target)
  if (stats) {
    sendFile(res, target, stats, { root: rootResolved, basePath: options.basePath })
    return true
  }

  const indexPath = path.join(rootResolved, 'index.html')
  sendFile(res, indexPath, statFile(indexPath), { root: rootResolved, basePath: options.basePath })
  return true
}

module.exports = { contentType, resolveWithin, rewriteHtmlPaths, serveStaticApp }
