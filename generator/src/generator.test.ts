import { createServer, type Server } from 'node:http'
import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import sharp from 'sharp'
import { PhotoGenerator } from './generator.js'
import { sourceFingerprint } from './scanner.js'
import type { CatalogPhoto, GeneratorConfig } from './types.js'

interface BackendCounters {
  originalUploads: number
  thumbnailUploads: number
  publications: number
  originalDeletes: number
  thumbnailDeletes: number
}

interface BackendFixture {
  server: Server
  counters: BackendCounters
  objects: Set<string>
  get catalog(): CatalogPhoto[]
  failNextPhotoStage: boolean
  url: string
}

const resources: Array<{ directory: string; server: Server }> = []

function numberValue(payload: Record<string, unknown>, key: string) {
  return Number(payload[key] || 0)
}

function catalogPhoto(photoID: string, payload: Record<string, unknown>): CatalogPhoto {
  return {
    key: String(payload.originalKey),
    photoId: photoID,
    sourcePath: String(payload.sourcePath),
    originalKey: String(payload.originalKey),
    thumbnailKey: String(payload.thumbnailKey),
    fingerprint: String(payload.fingerprint),
    thumbnailVersion: String(payload.thumbnailVersion),
    width: numberValue(payload, 'width'),
    height: numberValue(payload, 'height'),
  }
}

async function backendFixture(initialCatalog: CatalogPhoto[] = []) {
  let catalog = [...initialCatalog]
  const objects = new Set(initialCatalog.flatMap((photo) => [photo.originalKey || photo.key, photo.thumbnailKey]).filter((key): key is string => Boolean(key)))
  const counters: BackendCounters = {
    originalUploads: 0,
    thumbnailUploads: 0,
    publications: 0,
    originalDeletes: 0,
    thumbnailDeletes: 0,
  }
  const stagedPhotos = new Map<string, CatalogPhoto>()
  let failNextPhotoStage = false
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(Buffer.from(chunk))
    const segments = (request.url || '/').split('?')[0].split('/').filter(Boolean).map(decodeURIComponent)

    if (segments.join('/') === 'private/v1/catalog/photos' && request.method === 'GET') {
      response.setHeader('Content-Type', 'application/json')
      response.end(JSON.stringify({ photos: catalog }))
      return
    }

    const objectKind = segments[2]
    if (segments[0] === 'private' && segments[1] === 'v1' && (objectKind === 'originals' || objectKind === 'thumbnails')) {
      const key = segments.slice(3).join('/')
      if (request.method === 'HEAD') {
        response.statusCode = objects.has(key) ? 200 : 404
        response.end()
        return
      }
      if (request.method === 'PUT') {
        objects.add(key)
        if (objectKind === 'originals') counters.originalUploads += 1
        else counters.thumbnailUploads += 1
        response.statusCode = 201
        response.end()
        return
      }
      if (request.method === 'DELETE') {
        objects.delete(key)
        if (objectKind === 'originals') counters.originalDeletes += 1
        else counters.thumbnailDeletes += 1
        response.statusCode = 204
        response.end()
        return
      }
    }

    if (segments[0] === 'private' && segments[1] === 'v1' && segments[2] === 'generations') {
      const action = segments[4]
      if (request.method === 'POST' && segments.length === 3) {
        stagedPhotos.clear()
        response.statusCode = 202
        response.end()
        return
      }
      if (request.method === 'PUT' && action === 'photos') {
        if (failNextPhotoStage) {
          failNextPhotoStage = false
          response.statusCode = 500
          response.end('stage failed')
          return
        }
        const payload = JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown>
        stagedPhotos.set(segments[5], catalogPhoto(segments[5], payload))
        response.statusCode = 204
        response.end()
        return
      }
      if (request.method === 'PUT' && action === 'albums') {
        response.statusCode = 204
        response.end()
        return
      }
      if (request.method === 'POST' && action === 'publish') {
        catalog = [...stagedPhotos.values()]
        counters.publications += 1
        response.statusCode = 204
        response.end()
        return
      }
      if (request.method === 'POST' && action === 'fail') {
        response.statusCode = 204
        response.end()
        return
      }
    }

    response.statusCode = 204
    response.end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('server did not bind')
  return {
    server,
    counters,
    objects,
    get catalog() { return catalog },
    get failNextPhotoStage() { return failNextPhotoStage },
    set failNextPhotoStage(value: boolean) { failNextPhotoStage = value },
    url: `http://127.0.0.1:${address.port}`,
  } satisfies BackendFixture
}

afterEach(async () => {
  await Promise.all(resources.splice(0).map(async ({ directory, server }) => {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await rm(directory, { recursive: true, force: true })
  }))
})

async function fixture() {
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
  return { directory, imagePath, backend, config }
}

describe('PhotoGenerator', () => {
  it('reuses original and thumbnail work after restart', async () => {
    const { backend, config } = await fixture()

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

  it('regenerates only the thumbnail when the thumbnail version changes', async () => {
    const { backend, config } = await fixture()
    await new PhotoGenerator(config).reconcile()
    const originalKey = backend.catalog[0]?.originalKey
    const oldThumbnailKey = backend.catalog[0]?.thumbnailKey

    const updatedConfig = { ...config, thumbnailVersion: 'sharp-webp-v2' }
    const result = await new PhotoGenerator(updatedConfig).reconcile()

    expect(result.changed).toBe(true)
    expect(backend.counters.originalUploads).toBe(1)
    expect(backend.counters.thumbnailUploads).toBe(2)
    expect(backend.counters.originalDeletes).toBe(0)
    expect(backend.counters.thumbnailDeletes).toBe(1)
    expect(backend.catalog[0]?.originalKey).toBe(originalKey)
    expect(backend.catalog[0]?.thumbnailKey).not.toBe(oldThumbnailKey)
    expect(backend.catalog[0]?.thumbnailKey).toContain('sharp-webp-v2')
  })

  it('keeps the active catalog when source validation fails', async () => {
    const { backend, config, directory } = await fixture()
    await new PhotoGenerator(config).reconcile()
    const activeCatalog = JSON.stringify(backend.catalog)
    await writeFile(join(directory, 'broken.jpg'), 'not an image')

    await expect(new PhotoGenerator(config).reconcile()).rejects.toThrow()
    expect(JSON.stringify(backend.catalog)).toBe(activeCatalog)
    expect(backend.counters.publications).toBe(1)
  })

  it('publishes changes under new keys and removes only superseded objects', async () => {
    const { backend, config, imagePath } = await fixture()
    await new PhotoGenerator(config).reconcile()
    const oldOriginal = backend.catalog[0]?.originalKey
    const oldThumbnail = backend.catalog[0]?.thumbnailKey

    // Replace the bytes with a different valid image so this is a
    // changed-photo case.
    await sharp({ create: { width: 100, height: 70, channels: 3, background: '#993366' } }).jpeg().toFile(imagePath)
    const result = await new PhotoGenerator(config).reconcile()

    expect(result.changed).toBe(true)
    expect(backend.counters.originalUploads).toBe(2)
    expect(backend.counters.thumbnailUploads).toBe(2)
    expect(backend.counters.originalDeletes).toBe(1)
    expect(backend.counters.thumbnailDeletes).toBe(1)
    expect(backend.catalog[0]?.originalKey).not.toBe(oldOriginal)
    expect(backend.catalog[0]?.thumbnailKey).not.toBe(oldThumbnail)
    expect(backend.objects.has(oldOriginal || '')).toBe(false)
    expect(backend.objects.has(backend.catalog[0]?.originalKey || '')).toBe(true)
  })

  it('matches a moved photo by fingerprint without uploading it again', async () => {
    const { backend, config, directory, imagePath } = await fixture()
    await new PhotoGenerator(config).reconcile()
    const originalKey = backend.catalog[0]?.originalKey
    const thumbnailKey = backend.catalog[0]?.thumbnailKey
    const movedDirectory = join(directory, 'moved')
    await mkdir(movedDirectory)
    await rename(imagePath, join(movedDirectory, 'lake.jpg'))

    const result = await new PhotoGenerator(config).reconcile()

    expect(result.changed).toBe(true)
    expect(backend.counters.originalUploads).toBe(1)
    expect(backend.counters.thumbnailUploads).toBe(1)
    expect(backend.counters.originalDeletes).toBe(0)
    expect(backend.counters.thumbnailDeletes).toBe(0)
    expect(backend.catalog[0]?.sourcePath).toBe('moved/lake.jpg')
    expect(backend.catalog[0]?.originalKey).toBe(originalKey)
    expect(backend.catalog[0]?.thumbnailKey).toBe(thumbnailKey)
  })

  it('gives an added duplicate its own object identity', async () => {
    const { backend, config, directory, imagePath } = await fixture()
    await new PhotoGenerator(config).reconcile()
    const originalKey = backend.catalog[0]?.originalKey
    await mkdir(join(directory, 'copies'))
    await writeFile(join(directory, 'copies', 'lake.jpg'), await readFile(imagePath))

    const result = await new PhotoGenerator(config).reconcile()

    expect(result.changed).toBe(true)
    expect(backend.catalog).toHaveLength(2)
    expect(backend.counters.originalUploads).toBe(2)
    expect(backend.counters.thumbnailUploads).toBe(2)
    expect(backend.catalog.find((photo) => photo.sourcePath === 'lake.jpg')?.originalKey).toBe(originalKey)
    expect(backend.catalog.find((photo) => photo.sourcePath === 'copies/lake.jpg')?.originalKey).not.toBe(originalKey)
  })

  it('keeps the active catalog during an interrupted generation and resumes uploads', async () => {
    const { backend, config, imagePath } = await fixture()
    await new PhotoGenerator(config).reconcile()
    const activeCatalog = JSON.stringify(backend.catalog)
    await sharp({ create: { width: 100, height: 70, channels: 3, background: '#663399' } }).jpeg().toFile(imagePath)
    backend.failNextPhotoStage = true

    await expect(new PhotoGenerator(config).reconcile()).rejects.toThrow('stage photo')
    expect(JSON.stringify(backend.catalog)).toBe(activeCatalog)
    expect(backend.counters.publications).toBe(1)
    expect(backend.counters.originalUploads).toBe(2)
    expect(backend.counters.thumbnailUploads).toBe(2)

    const resumed = await new PhotoGenerator(config).reconcile()
    expect(resumed.changed).toBe(true)
    expect(backend.counters.publications).toBe(2)
    // The retry finds both objects that were uploaded before the interruption.
    expect(backend.counters.originalUploads).toBe(2)
    expect(backend.counters.thumbnailUploads).toBe(2)
  })

  it('deletes removed photos only after the empty generation is published', async () => {
    const { backend, config, imagePath } = await fixture()
    await new PhotoGenerator(config).reconcile()
    await rm(imagePath)

    const result = await new PhotoGenerator(config).reconcile()

    expect(result.changed).toBe(true)
    expect(backend.catalog).toHaveLength(0)
    expect(backend.counters.publications).toBe(2)
    expect(backend.counters.originalDeletes).toBe(1)
    expect(backend.counters.thumbnailDeletes).toBe(1)
    expect(backend.objects.size).toBe(0)
  })

  it('does not upload or regenerate an unchanged migrated 1,746-photo library after restart', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'portfolio-generator-migrated-'))
    const template = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#336699' } }).jpeg().toBuffer()
    const catalog: CatalogPhoto[] = []
    for (let index = 0; index < 1746; index += 1) {
      const sourcePath = `migrated-${index}.jpg`
      const fullPath = join(directory, sourcePath)
      await writeFile(fullPath, template)
      const fingerprint = await sourceFingerprint(fullPath, {})
      const originalKey = `library/${sourcePath}`
      const thumbnailKey = `thumbnails/sharp-webp-v1/migrated-${index}.webp`
      catalog.push({
        key: originalKey,
        photoId: `migrated-${index}`,
        sourcePath,
        originalKey,
        thumbnailKey,
        fingerprint,
        thumbnailVersion: 'sharp-webp-v1',
        width: 8,
        height: 8,
      })
    }
    const backend = await backendFixture(catalog)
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
    const second = await new PhotoGenerator(config).reconcile()

    expect(first.photos).toBe(1746)
    expect(second.changed).toBe(false)
    expect(backend.counters.originalUploads).toBe(0)
    expect(backend.counters.thumbnailUploads).toBe(0)
    expect(backend.counters.originalDeletes).toBe(0)
    expect(backend.counters.thumbnailDeletes).toBe(0)
    const state = JSON.parse(await readFile(join(config.stateDirectory, 'generator-state.json'), 'utf8')) as { published: boolean }
    expect(state.published).toBe(true)
  }, 60_000)
})
