import { createServer, type Server } from 'node:http'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import sharp from 'sharp'
import { PhotoGenerator } from './generator.js'
import type { CatalogPhoto, GeneratorConfig } from './types.js'

const resources: Array<{ directory: string; server: Server }> = []

async function backendFixture() {
  let catalog: CatalogPhoto[] = []
  const counters = { originalUploads: 0, thumbnailUploads: 0, thumbnailGenerations: 0, publications: 0 }
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(Buffer.from(chunk))
    const url = request.url || '/'
    if (url === '/private/v1/catalog/photos') {
      response.setHeader('Content-Type', 'application/json')
      response.end(JSON.stringify({ photos: catalog }))
      return
    }
    if (url.includes('/private/v1/originals/')) {
      if (request.method === 'PUT') counters.originalUploads += 1
      response.statusCode = request.method === 'HEAD' ? 404 : 201
      response.end()
      return
    }
    if (url.includes('/private/v1/thumbnails/')) {
      if (request.method === 'PUT') counters.thumbnailUploads += 1
      response.statusCode = request.method === 'HEAD' ? 404 : 201
      response.end()
      return
    }
    if (request.method === 'PUT' && url.includes('/photos/')) {
      const payload = JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown>
      const photoID = decodeURIComponent(url.split('/').at(-1) || '')
      catalog = [{
        key: String(payload.originalKey),
        photoId: photoID,
        sourcePath: String(payload.sourcePath),
        originalKey: String(payload.originalKey),
        thumbnailKey: String(payload.thumbnailKey),
        fingerprint: String(payload.fingerprint),
        thumbnailVersion: String(payload.thumbnailVersion),
        width: Number(payload.width),
        height: Number(payload.height),
      }]
      response.statusCode = 204
      response.end()
      return
    }
    if (request.method === 'POST' && url.endsWith('/publish')) {
      counters.publications += 1
      response.statusCode = 204
      response.end()
      return
    }
    response.statusCode = 204
    response.end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('server did not bind')
  return { server, counters, get catalog() { return catalog }, url: `http://127.0.0.1:${address.port}` }
}

afterEach(async () => {
  await Promise.all(resources.splice(0).map(async ({ directory, server }) => {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await rm(directory, { recursive: true, force: true })
  }))
})

describe('PhotoGenerator', () => {
  it('reuses original and thumbnail work after restart', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'portfolio-generator-'))
    const imagePath = join(directory, 'lake.jpg')
    await sharp({ create: { width: 80, height: 60, channels: 3, background: '#336699' } }).jpeg().toFile(imagePath)
    const backend = await backendFixture()
    resources.push({ directory, server: backend.server })
    const config: GeneratorConfig = {
      imageDirectory: directory,
      stateDirectory: join(directory, 'state'),
      backendURL: backend.url,
      sitePassword: 'secret',
      thumbnailVersion: 'sharp-webp-v1',
      debounceMilliseconds: 1,
    }

    const first = await new PhotoGenerator(config).reconcile()
    expect(first.changed).toBe(true)
    expect(backend.counters.originalUploads).toBe(1)
    expect(backend.counters.thumbnailUploads).toBe(1)
    expect(backend.counters.publications).toBe(1)

    const stateDetails = await stat(join(config.stateDirectory, 'generator-state.json'))
    expect(stateDetails.size).toBeGreaterThan(0)
    const second = await new PhotoGenerator(config).reconcile()
    expect(second.changed).toBe(false)
    expect(backend.counters.originalUploads).toBe(1)
    expect(backend.counters.thumbnailUploads).toBe(1)
    expect(backend.counters.publications).toBe(1)
  })
})
