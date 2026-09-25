import { randomBytes } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { actionSummary, ConfirmationStore, isPublisherAction, writeActions } from './actions.js'
import { readFeatured, saveFeatured } from './featured.js'
import type { OperationRunner } from './operations.js'
import type { PhotoIndex, PublisherUIConfig } from './types.js'
import type { ThumbnailCache } from './thumbnails.js'

const publicDirectory = fileURLToPath(new URL('../public', import.meta.url))
const contentTypes: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8' }

function headers(response: ServerResponse) {
  response.setHeader('X-Content-Type-Options', 'nosniff')
  response.setHeader('X-Frame-Options', 'DENY')
  response.setHeader('Referrer-Policy', 'no-referrer')
  response.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'")
  response.setHeader('Cache-Control', 'no-store')
}

function json(response: ServerResponse, status: number, value: unknown) {
  response.statusCode = status; response.setHeader('Content-Type', 'application/json; charset=utf-8'); response.end(JSON.stringify(value))
}

async function body(request: IncomingMessage): Promise<unknown> {
  const parts: Buffer[] = []; let size = 0
  for await (const part of request) {
    const chunk = Buffer.from(part); size += chunk.length
    if (size > 1_000_000) throw new Error('request body is too large')
    parts.push(chunk)
  }
  return parts.length ? JSON.parse(Buffer.concat(parts).toString('utf8')) : {}
}

export function createPublisherServer(dependencies: {
  config: PublisherUIConfig
  index: PhotoIndex
  thumbnails: ThumbnailCache
  operations: OperationRunner
}) {
  const { config, index, thumbnails, operations } = dependencies
  const csrfToken = randomBytes(24).toString('base64url')
  const confirmations = new ConfirmationStore()

  const server = createServer(async (request, response) => {
    headers(response)
    const host = request.headers.host ?? ''
    if (!/^(?:127\.0\.0\.1|localhost)(?::\d+)?$/.test(host)) return json(response, 403, { error: 'loopback host required' })
    const url = new URL(request.url ?? '/', `http://${host}`)
    try {
      if (url.pathname.startsWith('/api/') && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method ?? '')) {
        if (request.headers['x-publisher-csrf'] !== csrfToken) return json(response, 403, { error: 'invalid CSRF token' })
      }
      if (request.method === 'GET' && url.pathname === '/api/v1/status') {
        const selection = await readFeatured(index)
        return json(response, 200, { photoRoot: config.photoRoot.split(/[\\/]/).at(-1) || 'Photo library', includedDirectories: config.includedDirectories, excludedDirectories: config.excludedDirectories, backend: config.backendURL ?? 'SSH tunnel on demand', photos: index.photos.length, scanErrors: index.errors, featuredPhotos: selection.paths.length, operation: operations.snapshot() })
      }
      if (request.method === 'GET' && url.pathname === '/api/v1/tree') return json(response, 200, { tree: index.tree })
      if (request.method === 'GET' && url.pathname === '/api/v1/photos') {
        const directory = url.searchParams.get('directory') ?? ''
        const recursive = url.searchParams.get('recursive') === 'true'
        const query = (url.searchParams.get('query') ?? '').toLowerCase()
        const photos = index.photos.filter((photo) => (!directory || photo.directory === directory || (recursive && photo.directory.startsWith(`${directory}/`))) && (!query || photo.sourcePath.toLowerCase().includes(query)))
        return json(response, 200, { photos: photos.map(({ absolutePath: _absolutePath, ...photo }) => photo) })
      }
      const thumbnailMatch = /^\/api\/v1\/photos\/([a-f0-9]+)\/thumbnail$/.exec(url.pathname)
      if (request.method === 'GET' && thumbnailMatch) {
        const photo = index.byID.get(thumbnailMatch[1])
        if (!photo) return json(response, 404, { error: 'photo not found' })
        const contents = await thumbnails.get(photo)
        response.statusCode = 200; response.setHeader('Content-Type', 'image/webp'); response.setHeader('Cache-Control', 'private, max-age=3600'); return response.end(contents)
      }
      if (request.method === 'GET' && url.pathname === '/api/v1/featured') {
        const selection = await readFeatured(index)
        const photos = selection.paths
          .map((path) => index.byPath.get(path))
          .filter((photo) => photo !== undefined)
          .map(({ absolutePath: _absolutePath, ...photo }) => photo)
        return json(response, 200, { ...selection, photos })
      }
      if (request.method === 'PUT' && url.pathname === '/api/v1/featured') {
        const payload = await body(request) as { paths?: unknown }
        return json(response, 200, { paths: await saveFeatured(index, payload.paths) })
      }
      const prepareMatch = /^\/api\/v1\/actions\/([^/]+)\/prepare$/.exec(url.pathname)
      if (request.method === 'POST' && prepareMatch && isPublisherAction(prepareMatch[1])) {
        const featured = await readFeatured(index)
        const summary = actionSummary(prepareMatch[1], config.includedDirectories, config.backendURL ?? 'production through SSH', featured.paths.length)
        return json(response, 200, { summary, requiresConfirmation: writeActions.has(summary.action), token: writeActions.has(summary.action) ? confirmations.issue(summary) : undefined })
      }
      const startMatch = /^\/api\/v1\/actions\/([^/]+)\/start$/.exec(url.pathname)
      if (request.method === 'POST' && startMatch && isPublisherAction(startMatch[1])) {
        const payload = await body(request) as { token?: string }
        const featured = await readFeatured(index)
        const summary = actionSummary(startMatch[1], config.includedDirectories, config.backendURL ?? 'production through SSH', featured.paths.length)
        if (writeActions.has(summary.action) && (!payload.token || !confirmations.consume(payload.token, summary))) return json(response, 409, { error: 'confirmation is missing, expired, or stale' })
        return json(response, 202, { operation: operations.start(summary.action) })
      }
      if (request.method === 'GET' && url.pathname === '/api/v1/operations/current') return json(response, 200, { operation: operations.snapshot() })
      const eventsMatch = /^\/api\/v1\/operations\/([^/]+)\/events$/.exec(url.pathname)
      if (request.method === 'GET' && eventsMatch) {
        const snapshot = operations.snapshot()
        if (!snapshot || snapshot.id !== eventsMatch[1]) return json(response, 404, { error: 'operation not found' })
        response.statusCode = 200; response.setHeader('Content-Type', 'text/event-stream'); response.setHeader('Connection', 'keep-alive'); response.flushHeaders()
        for (const event of snapshot.events) response.write(`data: ${JSON.stringify(event)}\n\n`)
        if (snapshot.state !== 'running') return response.end()
        const unsubscribe = operations.subscribe((event) => event ? response.write(`data: ${JSON.stringify(event)}\n\n`) : response.end())
        request.once('close', unsubscribe)
        return
      }
      if (request.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
        const html = (await readFile(join(publicDirectory, 'index.html'), 'utf8')).replace('__CSRF_TOKEN__', csrfToken)
        response.statusCode = 200; response.setHeader('Content-Type', contentTypes['.html']); return response.end(html)
      }
      if (request.method === 'GET' && ['/styles.css', '/featured.css', '/app.js'].includes(url.pathname)) {
        const path = join(publicDirectory, url.pathname.slice(1)); response.statusCode = 200; response.setHeader('Content-Type', contentTypes[extname(path)]); return createReadStream(path).pipe(response)
      }
      return json(response, 404, { error: 'not found' })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return json(response, message.includes('already running') ? 409 : 400, { error: message })
    }
  })
  return { server, csrfToken }
}
