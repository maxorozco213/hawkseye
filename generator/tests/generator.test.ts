import { createServer, type Server } from 'node:http'
import { mkdir, mkdtemp, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import sharp from 'sharp'
import { BackendClient, type PublishSettings } from '../src/publishing/backend-client.js'
import { PhotoGenerator } from '../src/publishing/generator.js'
import type { ProductionManifest, ProductionManifestV2 } from '../src/publishing/production-manifest.js'
import { sourceFingerprint } from '../src/library/scanner.js'
import type { CatalogPhoto, GeneratorConfig } from '../src/shared/types.js'

interface BackendCounters {
  leaseAcquisitions: number
  leaseReleaseAttempts: number
  leaseReleases: number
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
  generationScopes: string[]
  publishedSources: string[][]
  publishedFeaturedPaths: string[][]
  publishedSettings: PublishSettings[]
  publishedAlbums: string[][]
  get catalogReads(): number
  get catalogRevision(): number
  get catalog(): CatalogPhoto[]
  get failCalls(): number
  failNextPhotoStage: boolean
  leaseHeld: boolean
  releaseFailuresRemaining: number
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
    size: numberValue(payload, 'size'),
  }
}

async function backendFixture(initialCatalog: CatalogPhoto[] = []) {
  let catalog = [...initialCatalog]
  const objects = new Set(initialCatalog.flatMap((photo) => [photo.originalKey || photo.key, photo.thumbnailKey]).filter((key): key is string => Boolean(key)))
  const counters: BackendCounters = {
    leaseAcquisitions: 0,
    leaseReleaseAttempts: 0,
    leaseReleases: 0,
    originalUploads: 0,
    thumbnailUploads: 0,
    publications: 0,
    originalDeletes: 0,
    thumbnailDeletes: 0,
  }
  const stagedPhotos = new Map<string, CatalogPhoto>()
  const generationScopes: string[] = []
  const publishedSources: string[][] = []
  const publishedFeaturedPaths: string[][] = []
  const publishedSettings: PublishSettings[] = []
  const publishedAlbums: string[][] = []
  let currentSettings: PublishSettings = {
    title: 'Featured',
    subtitle: 'A little bit of this, a little bit of that.',
    photos: [],
  }
  let activeGenerationScope = ''
  let activeGenerationMode = 'replace'
  let activeExpectedRevision: number | undefined
  let stagedDeletions = new Set<string>()
  let catalogRevision = 1
  let catalogReads = 0
  let failCalls = 0
  let activeLeaseToken = ''
  let failNextPhotoStage = false
  let releaseFailuresRemaining = 0
  let stagedAlbums = new Set<string>()
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(Buffer.from(chunk))
    const requestURL = new URL(request.url || '/', 'http://fixture')
    const segments = requestURL.pathname.split('/').filter(Boolean).map(decodeURIComponent)

    if (segments.join('/') === 'private/v1/publication-lease') {
      if (request.method === 'POST') {
        if (activeLeaseToken) {
          response.statusCode = 409
          response.end('publication already in progress')
          return
        }
        activeLeaseToken = `fixture-lease-${counters.leaseAcquisitions + 1}`
        counters.leaseAcquisitions += 1
        response.statusCode = 201
        response.setHeader('Content-Type', 'application/json')
        response.end(JSON.stringify({
          token: activeLeaseToken,
          expiresAt: new Date(Date.now() + 300_000).toISOString(),
        }))
        return
      }
      if (request.headers['x-photo-publication-lease'] !== activeLeaseToken) {
        response.statusCode = 409
        response.end('publication lease is not held')
        return
      }
      if (request.method === 'PUT') {
        response.setHeader('Content-Type', 'application/json')
        response.end(JSON.stringify({
          token: activeLeaseToken,
          expiresAt: new Date(Date.now() + 300_000).toISOString(),
        }))
        return
      }
      if (request.method === 'DELETE') {
        counters.leaseReleaseAttempts += 1
        if (releaseFailuresRemaining > 0) {
          releaseFailuresRemaining -= 1
          response.statusCode = 503
          response.end('temporary release failure')
          return
        }
        activeLeaseToken = ''
        counters.leaseReleases += 1
        response.statusCode = 204
        response.end()
        return
      }
    }

    const generatorWrite = segments[0] === 'private'
      && segments[1] === 'v1'
      && request.method !== 'GET'
      && request.method !== 'HEAD'
    if (generatorWrite && request.headers['x-photo-publication-lease'] !== activeLeaseToken) {
      response.statusCode = 409
      response.end('publication lease is not held')
      return
    }

    if (segments.join('/') === 'api/v1/portfolio/home' && request.method === 'GET') {
      response.setHeader('Content-Type', 'application/json')
      response.end(JSON.stringify({ settings: currentSettings, photos: [] }))
      return
    }

    if (segments.join('/') === 'private/v1/catalog/photos' && request.method === 'GET') {
      catalogReads += 1
      const directory = requestURL.searchParams.get('directory') || ''
      const inScope = (sourcePath: string) => directory === ''
        ? true
        : directory === '.'
          ? !sourcePath.includes('/')
          : sourcePath === directory || sourcePath.startsWith(`${directory}/`)
      response.setHeader('Content-Type', 'application/json')
      response.end(JSON.stringify({ photos: catalog.filter((photo) => inScope(photo.sourcePath || '')) }))
      return
    }

    if (segments.join('/') === 'private/v1/catalog/manifest' && request.method === 'GET') {
      response.setHeader('Content-Type', 'application/json')
      response.end(JSON.stringify({
        revision: catalogRevision,
        photos: catalog.map((photo) => ({
          sourcePath: photo.sourcePath,
          originalKey: photo.originalKey || photo.key,
          thumbnailKey: photo.thumbnailKey || '',
          fingerprint: photo.fingerprint || '',
          thumbnailVersion: photo.thumbnailVersion || '',
        })),
      }))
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
        const payload = JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown>
        activeGenerationScope = String(payload.scopePath || '')
        activeGenerationMode = String(payload.mode || 'replace')
        activeExpectedRevision = payload.expectedCatalogRevision === undefined
          ? undefined
          : Number(payload.expectedCatalogRevision)
        generationScopes.push(activeGenerationScope)
        stagedPhotos.clear()
        stagedAlbums = new Set()
        stagedDeletions = new Set()
        if ((activeGenerationMode === 'append' || activeGenerationMode === 'delta') && activeExpectedRevision !== catalogRevision) {
          response.statusCode = 409
          response.end('catalog revision is stale')
          return
        }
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
        stagedAlbums.add(segments.slice(5).join('/'))
        response.statusCode = 204
        response.end()
        return
      }
      if (request.method === 'POST' && action === 'deletions') {
        const payload = JSON.parse(Buffer.concat(chunks).toString()) as { sourcePath?: unknown }
        stagedDeletions.add(String(payload.sourcePath || ''))
        response.statusCode = 204
        response.end()
        return
      }
      if (request.method === 'POST' && action === 'publish') {
        const payload = JSON.parse(Buffer.concat(chunks).toString()) as PublishSettings
        if ((activeGenerationMode === 'append' || activeGenerationMode === 'delta') && activeExpectedRevision !== catalogRevision) {
          response.statusCode = 409
          response.end('catalog revision is stale')
          return
        }
        const inScope = (sourcePath: string) => activeGenerationScope === ''
          ? true
          : activeGenerationScope === '.'
            ? !sourcePath.includes('/')
            : sourcePath === activeGenerationScope || sourcePath.startsWith(`${activeGenerationScope}/`)
        if (activeGenerationMode === 'append' || activeGenerationMode === 'delta') {
          catalog = [
            ...catalog.filter((photo) => !stagedDeletions.has(photo.sourcePath || '') && ![...stagedPhotos.values()].some((staged) => staged.sourcePath === photo.sourcePath)),
            ...stagedPhotos.values(),
          ]
        } else {
          catalog = activeGenerationScope === ''
            ? [...stagedPhotos.values()]
            : [...catalog.filter((photo) => !inScope(photo.sourcePath || '')), ...stagedPhotos.values()]
        }
        catalogRevision += 1
        publishedSources.push([...stagedPhotos.values()].map((photo) => photo.sourcePath || '').sort())
        currentSettings = payload
        publishedSettings.push(payload)
        publishedFeaturedPaths.push(Array.isArray(payload.photos)
          ? payload.photos.filter((entry): entry is string => typeof entry === 'string')
          : [])
        publishedAlbums.push([...stagedAlbums].sort())
        counters.publications += 1
        response.statusCode = 200
        response.setHeader('Content-Type', 'application/json')
        response.end(JSON.stringify({ revision: catalogRevision }))
        return
      }
      if (request.method === 'POST' && action === 'fail') {
        failCalls += 1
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
    generationScopes,
    publishedSources,
    publishedFeaturedPaths,
    publishedSettings,
    publishedAlbums,
    get catalogRevision() { return catalogRevision },
    get catalogReads() { return catalogReads },
    get catalog() { return catalog },
    get failCalls() { return failCalls },
    get failNextPhotoStage() { return failNextPhotoStage },
    set failNextPhotoStage(value: boolean) { failNextPhotoStage = value },
    get leaseHeld() { return Boolean(activeLeaseToken) },
    set leaseHeld(value: boolean) { activeLeaseToken = value ? 'held-by-another-publisher' : '' },
    get releaseFailuresRemaining() { return releaseFailuresRemaining },
    set releaseFailuresRemaining(value: number) { releaseFailuresRemaining = value },
    url: `http://127.0.0.1:${address.port}`,
  } satisfies BackendFixture
}

function manifestFromBackend(backend: BackendFixture): ProductionManifestV2 {
  return {
    version: 2,
    source: 'production-catalog',
    syncedAt: new Date().toISOString(),
    revision: backend.catalogRevision,
    entries: backend.catalog.map((photo) => ({
      sourcePath: photo.sourcePath || '',
      originalKey: photo.originalKey || photo.key,
      thumbnailKey: photo.thumbnailKey || '',
      fingerprint: photo.fingerprint || '',
      thumbnailVersion: photo.thumbnailVersion || '',
    })),
  }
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
  it('fails before uploading when another publication holds the global lease', async () => {
    const { backend, config } = await fixture()
    backend.leaseHeld = true

    await expect(new PhotoGenerator(config).reconcile()).rejects.toThrow(
      'acquire publication lease: 409 publication already in progress',
    )
    expect(backend.counters.originalUploads).toBe(0)
    expect(backend.counters.thumbnailUploads).toBe(0)
    expect(backend.counters.publications).toBe(0)
  })

  it('releases the global lease after publication', async () => {
    const { backend, config } = await fixture()

    await new PhotoGenerator(config).reconcile()

    expect(backend.counters.leaseAcquisitions).toBe(1)
    expect(backend.counters.leaseReleases).toBe(1)
    expect(backend.leaseHeld).toBe(false)
  })

  it('retries transient publication lease release failures', async () => {
    const { backend, config } = await fixture()
    backend.releaseFailuresRemaining = 2

    await new PhotoGenerator(config).reconcile()

    expect(backend.counters.leaseReleaseAttempts).toBe(3)
    expect(backend.counters.leaseReleases).toBe(1)
    expect(backend.leaseHeld).toBe(false)
  })

  it('loads the existing site settings for a local publisher preflight', async () => {
    const { config } = await fixture()

    const settings = await new BackendClient(config).siteSettings()

    expect(settings).toEqual({
      title: 'Featured',
      subtitle: 'A little bit of this, a little bit of that.',
      photos: [],
    })
  })

  it('publishes ordered configured paths and skips invalid neighboring entries', async () => {
    const { backend, config, directory } = await fixture()
    await mkdir(join(directory, 'Walla Walla, WA'))
    await mkdir(join(directory, 'portraits'))
    await sharp({ create: { width: 90, height: 60, channels: 3, background: '#663399' } })
      .jpeg().toFile(join(directory, 'Walla Walla, WA', '20250510-DSC09872.jpg'))
    await sharp({ create: { width: 90, height: 60, channels: 3, background: '#996633' } })
      .jpeg().toFile(join(directory, 'portraits', 'person.jpg'))
    await writeFile(join(directory, 'featured.json'), '[]\n')
    await new PhotoGenerator(config).reconcile()
    const originalUploads = backend.counters.originalUploads
    const thumbnailUploads = backend.counters.thumbnailUploads

    await writeFile(join(directory, 'featured.json'), JSON.stringify([
      'Walla Walla, WA/20250510-DSC09872.jpg',
      '',
      42,
      'portraits/person.jpg',
      'Walla Walla, WA/20250510-DSC09872.jpg',
      '../outside.jpg',
      '/absolute.jpg',
      'notes.txt',
      'missing.jpg',
      'portraits\\person.jpg',
    ]))

    const result = await new PhotoGenerator(config).reconcile()

    expect(result.changed).toBe(true)
    expect(backend.publishedFeaturedPaths.at(-1)).toEqual([
      'Walla Walla, WA/20250510-DSC09872.jpg',
      'portraits/person.jpg',
    ])
    expect(backend.counters.originalUploads).toBe(originalUploads)
    expect(backend.counters.thumbnailUploads).toBe(thumbnailUploads)
    expect(backend.catalog.filter((photo) => photo.sourcePath === 'portraits/person.jpg')).toHaveLength(1)
  })

  it('preserves supplied site settings without changing normal generator defaults', async () => {
    const { backend, config } = await fixture()
    const settings: PublishSettings = {
      title: 'Current selection',
      subtitle: 'Keep this text.',
      photos: ['outside-this-scope/photo.jpg', 'lake.jpg'],
    }

    await new PhotoGenerator(config).reconcile(['.'], settings)

    expect(backend.publishedSettings.at(-1)).toEqual(settings)
  })

  it('treats a featured directory as an ordinary album and ignores sidecar flags', async () => {
    const { backend, config, directory, imagePath } = await fixture()
    await mkdir(join(directory, 'featured'))
    await sharp({ create: { width: 90, height: 60, channels: 3, background: '#663399' } })
      .jpeg().toFile(join(directory, 'featured', 'photo.jpg'))
    await writeFile(join(directory, 'featured.json'), '[]\n')
    await writeFile(`${imagePath}.json`, '{"featured":true}\n')

    const withoutLegacyFlag = await sourceFingerprint(imagePath, {})
    const withLegacyFlag = await sourceFingerprint(imagePath, { featured: true })
    await new PhotoGenerator(config).reconcile()

    expect(withLegacyFlag).toBe(withoutLegacyFlag)
    expect(backend.publishedFeaturedPaths.at(-1)).toEqual([])
    expect(backend.publishedAlbums.at(-1)).toContain('featured')
    expect(backend.catalog.some((photo) => photo.sourcePath === 'featured/photo.jpg')).toBe(true)
  })

  it('publishes an empty selection for malformed config without failing the catalog', async () => {
    const { backend, config, directory } = await fixture()
    await writeFile(join(directory, 'featured.json'), '[]\n')
    await new PhotoGenerator(config).reconcile()

    await writeFile(join(directory, 'featured.json'), '{not json\n')
    const result = await new PhotoGenerator(config).reconcile()

    expect(result.changed).toBe(true)
    expect(backend.publishedFeaturedPaths.at(-1)).toEqual([])
    expect(backend.catalog).toHaveLength(1)
  })

  it('preserves a legacy original key while generating its missing thumbnail', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'portfolio-generator-legacy-'))
    await sharp({ create: { width: 80, height: 60, channels: 3, background: '#336699' } })
      .jpeg().toFile(join(directory, 'lake.jpg'))
    const originalKey = 'library/lake.jpg'
    const backend = await backendFixture([{
      key: originalKey,
      photoId: 'legacy-lake',
      sourcePath: 'lake.jpg',
      originalKey,
      thumbnailKey: '',
      fingerprint: '',
      thumbnailVersion: '',
      width: 80,
      height: 60,
    }])
    resources.push({ directory, server: backend.server })
    const config: GeneratorConfig = {
      imageDirectory: directory,
      stateDirectory: join(directory, 'state'),
      backendURL: backend.url,
      sitePassword: 'secret',
      thumbnailVersion: 'sharp-webp-v1',
      debounceMilliseconds: 1,
    }

    await new PhotoGenerator(config).reconcile()

    expect(backend.counters.originalUploads).toBe(0)
    expect(backend.counters.thumbnailUploads).toBe(1)
    expect(backend.catalog[0]?.originalKey).toBe(originalKey)
    expect(backend.catalog[0]?.thumbnailKey).toBeTruthy()
    expect(backend.catalog[0]?.thumbnailVersion).toBe('sharp-webp-v1')
  })

  it('reuses original and thumbnail work after restart', async () => {
    const { backend, config } = await fixture()

    const first = await new PhotoGenerator(config).reconcile()
    expect(first.changed).toBe(true)
    expect(first.uploadedPhotos).toEqual(['lake.jpg'])
    expect(backend.counters.originalUploads).toBe(1)
    expect(backend.counters.thumbnailUploads).toBe(1)
    expect(backend.counters.publications).toBe(1)

    const stateDetails = await stat(join(config.stateDirectory, 'generator-state.json'))
    expect(stateDetails.size).toBeGreaterThan(0)
    const second = await new PhotoGenerator(config).reconcile()
    expect(second.changed).toBe(false)
    expect(second.uploadedPhotos).toEqual([])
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

  it('publishes only the directory whose metadata manifest diverged', async () => {
    const { backend, config, directory } = await fixture()
    await mkdir(join(directory, 'changed'))
    await mkdir(join(directory, 'unchanged'))
    await sharp({ create: { width: 90, height: 60, channels: 3, background: '#663399' } })
      .jpeg().toFile(join(directory, 'changed', 'photo.jpg'))
    await sharp({ create: { width: 90, height: 60, channels: 3, background: '#996633' } })
      .jpeg().toFile(join(directory, 'unchanged', 'photo.jpg'))

    await new PhotoGenerator(config).reconcile()
    const unchangedBefore = backend.catalog.find((photo) => photo.sourcePath === 'unchanged/photo.jpg')
    const uploadsBefore = backend.counters.originalUploads
    await sharp({ create: { width: 120, height: 80, channels: 3, background: '#339966' } })
      .jpeg().toFile(join(directory, 'changed', 'photo.jpg'))

    const result = await new PhotoGenerator(config).reconcile()

    expect(result.changed).toBe(true)
    expect(backend.generationScopes).toEqual(['', 'changed'])
    expect(backend.publishedSources[1]).toEqual(['changed/photo.jpg'])
    expect(backend.counters.originalUploads).toBe(uploadsBefore + 1)
    expect(backend.catalog.find((photo) => photo.sourcePath === 'unchanged/photo.jpg')).toEqual(unchangedBefore)
  })

  it('records the directory manifest as each scoped database generation publishes', async () => {
    const { backend, config, directory } = await fixture()
    await mkdir(join(directory, 'seattle'))
    await sharp({ create: { width: 90, height: 60, channels: 3, background: '#663399' } })
      .jpeg().toFile(join(directory, 'seattle', 'photo.jpg'))
    await new PhotoGenerator(config).reconcile()

    await writeFile(join(directory, 'seattle', 'notes.txt'), 'metadata')
    await new PhotoGenerator(config).reconcile()

    const state = JSON.parse(await readFile(join(config.stateDirectory, 'generator-state.json'), 'utf8')) as {
      manifestReady: boolean
      directories: Record<string, { status: string; signature: string; files: Record<string, string> }>
      syncs: Record<string, { status: string; generationId: string }>
    }
    expect(state.manifestReady).toBe(true)
    expect(state.directories.seattle?.status).toBe('published')
    expect(state.directories.seattle?.files['notes.txt']).toContain(':')
    expect(state.syncs.seattle?.status).toBe('published')
    expect(state.syncs.seattle?.generationId).toBeTruthy()
    expect(backend.generationScopes).toEqual(['', 'seattle'])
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
    expect(result.uploadedPhotos).toEqual(['lake.jpg'])
    expect(backend.counters.originalUploads).toBe(2)
    expect(backend.counters.thumbnailUploads).toBe(2)
    expect(backend.counters.originalDeletes).toBe(1)
    expect(backend.counters.thumbnailDeletes).toBe(1)
    expect(backend.catalog[0]?.originalKey).not.toBe(oldOriginal)
    expect(backend.catalog[0]?.thumbnailKey).not.toBe(oldThumbnail)
    expect(backend.objects.has(oldOriginal || '')).toBe(false)
    expect(backend.objects.has(backend.catalog[0]?.originalKey || '')).toBe(true)
  })

  it('syncs an exact photo by content even when its size and timestamps are preserved', async () => {
    const { backend, config, imagePath } = await fixture()
    const original = await readFile(imagePath)
    const edited = await sharp({ create: { width: 80, height: 60, channels: 3, background: '#993366' } }).jpeg().toBuffer()
    // JPEG permits trailing padding. Keep both valid images exactly the same size.
    const size = Math.max(original.length, edited.length)
    const originalBytes = Buffer.concat([original, Buffer.alloc(size - original.length)])
    const editedBytes = Buffer.concat([edited, Buffer.alloc(size - edited.length)])
    const timestamp = new Date('2026-01-01T00:00:00Z')
    await writeFile(imagePath, originalBytes)
    await utimes(imagePath, timestamp, timestamp)
    await new PhotoGenerator(config).reconcile()
    const manifest = manifestFromBackend(backend)
    const oldOriginal = backend.catalog[0]!.originalKey!
    const oldThumbnail = backend.catalog[0]!.thumbnailKey!
    const before = await stat(imagePath)

    await writeFile(imagePath, editedBytes)
    await utimes(imagePath, timestamp, timestamp)
    const after = await stat(imagePath)
    expect(after.size).toBe(before.size)
    expect(after.mtimeMs).toBe(before.mtimeMs)
    expect(after.birthtimeMs).toBe(before.birthtimeMs)

    const sync = () => new PhotoGenerator(config).reconcileDelta(['lake.jpg'], 'photos', manifestFromBackend(backend), {
      title: 'Featured', subtitle: 'Latest', photos: [],
    })
    const result = await sync()

    expect(result.changed).toBe(true)
    expect(result.uploadedPhotos).toEqual(['lake.jpg'])
    expect(backend.counters.originalUploads).toBe(2)
    expect(backend.counters.thumbnailUploads).toBe(2)
    expect(backend.catalog[0]!.fingerprint).not.toBe(manifest.entries[0]!.fingerprint)
    expect(backend.catalog[0]!.originalKey).not.toBe(oldOriginal)
    expect(backend.catalog[0]!.thumbnailKey).not.toBe(oldThumbnail)
    expect(backend.objects.has(backend.catalog[0]!.originalKey!)).toBe(true)
    expect(backend.objects.has(oldOriginal)).toBe(false)
    expect(backend.objects.has(oldThumbnail)).toBe(false)
    expect((await sync()).changed).toBe(false)
  })

  it('syncs mixed directories and files recursively without removing absent photos', async () => {
    const { backend, config, directory, imagePath } = await fixture()
    await mkdir(join(directory, 'selected', 'nested'), { recursive: true })
    await mkdir(join(directory, 'unrelated'))
    await mkdir(join(directory, 'selected', 'excluded'))
    config.excludedDirectories = ['selected/excluded']
    const otherPath = join(directory, 'selected', 'nested', 'other.jpg')
    await writeFile(otherPath, await readFile(imagePath))
    await writeFile(join(directory, 'unrelated', 'missing.jpg'), await readFile(imagePath))
    await writeFile(join(directory, 'selected', 'missing.jpg'), await readFile(imagePath))
    await writeFile(join(directory, 'selected', 'unchanged.jpg'), await readFile(imagePath))
    await writeFile(join(directory, 'selected', 'excluded', 'broken.jpg'), 'not an image')
    await writeFile(join(directory, 'selected', '.hidden.jpg'), 'not an image')
    await new PhotoGenerator(config).reconcile()
    const untouched = structuredClone(backend.catalog.find((photo) => photo.sourcePath === 'unrelated/missing.jpg'))
    const beforeState = JSON.parse(await readFile(join(config.stateDirectory, 'generator-state.json'), 'utf8'))
    await rm(join(directory, 'unrelated'), { recursive: true })
    await rm(join(directory, 'selected', 'missing.jpg'))
    await writeFile(join(directory, 'broken.jpg'), 'not an image')
    const edited = await sharp({ create: { width: 100, height: 70, channels: 3, background: '#993366' } }).jpeg().toBuffer()
    await writeFile(imagePath, edited)
    await writeFile(otherPath, edited)

    const result = await new PhotoGenerator(config).reconcileDelta(
      ['lake.jpg', 'selected/', 'selected/nested/other.jpg', 'lake.jpg'], 'photos', manifestFromBackend(backend),
      { title: 'Featured', subtitle: 'Latest', photos: ['lake.jpg'] },
    )

    expect(result.changedPhotos).toEqual(['lake.jpg', 'selected/nested/other.jpg'])
    expect(result.uploadedPhotos).toEqual(['lake.jpg', 'selected/nested/other.jpg'])
    expect(result.removedPhotos).toEqual([])
    expect(backend.publishedSources.at(-1)).toEqual(['lake.jpg', 'selected/nested/other.jpg'])
    expect(backend.catalog.some((photo) => photo.sourcePath === 'selected/missing.jpg')).toBe(true)
    expect(backend.catalog.find((photo) => photo.sourcePath === 'unrelated/missing.jpg')).toEqual(untouched)
    expect(backend.publishedFeaturedPaths.at(-1)).toEqual(['lake.jpg'])
    const afterState = JSON.parse(await readFile(join(config.stateDirectory, 'generator-state.json'), 'utf8'))
    expect(afterState.directories.unrelated).toEqual(beforeState.directories.unrelated)
  })

  it('adds a selected new photo while preserving existing catalog photos', async () => {
    const { backend, config, directory, imagePath } = await fixture()
    await new PhotoGenerator(config).reconcile()
    const existing = structuredClone(backend.catalog[0])
    await writeFile(join(directory, 'new.jpg'), await readFile(imagePath))

    const result = await new PhotoGenerator(config).reconcileDelta(['new.jpg'], 'photos', manifestFromBackend(backend))

    expect(result.newPhotos).toEqual(['new.jpg'])
    expect(result.changedPhotos).toEqual([])
    expect(result.removedPhotos).toEqual([])
    expect(backend.catalog).toHaveLength(2)
    expect(backend.catalog.find((photo) => photo.sourcePath === 'lake.jpg')).toEqual(existing)
  })

  it('rejects an excluded selected photo before acquiring a publication lease', async () => {
    const { backend, config, directory, imagePath } = await fixture()
    await mkdir(join(directory, 'excluded'))
    await writeFile(join(directory, 'excluded', 'photo.jpg'), await readFile(imagePath))

    await expect(new PhotoGenerator({ ...config, excludedDirectories: ['excluded'] }).reconcileDelta(
      ['excluded/photo.jpg'], 'photos', manifestFromBackend(backend),
    )).rejects.toThrow('photo path is excluded')
    expect(backend.counters.leaseAcquisitions).toBe(0)
    expect(backend.counters.publications).toBe(0)
  })

  it.each(['missing.jpg', '../escape.jpg', '/absolute.jpg', 'notes.txt', '.hidden.jpg'])(
    'rejects an invalid photo target before publishing: %s', async (target) => {
      const { backend, config } = await fixture()
      await mkdir(join(config.imageDirectory, 'selected'))
      await writeFile(join(config.imageDirectory, 'notes.txt'), 'notes')
      await expect(new PhotoGenerator(config).reconcileDelta([target], 'photos', manifestFromBackend(backend))).rejects.toThrow()
      expect(backend.counters.leaseAcquisitions).toBe(0)
      expect(backend.counters.publications).toBe(0)
    },
  )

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
    expect(result.uploadedPhotos).toEqual([])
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

  it('removes an excluded subtree from production without deleting local files', async () => {
    const { backend, config, directory } = await fixture()
    const privateDirectory = join(directory, 'Travel', 'Private')
    const publicPath = join(directory, 'Travel', 'public.jpg')
    const privatePath = join(privateDirectory, 'hidden.jpg')
    await mkdir(privateDirectory, { recursive: true })
    await Promise.all([
      sharp({ create: { width: 80, height: 60, channels: 3, background: '#336699' } })
        .jpeg().toFile(publicPath),
      sharp({ create: { width: 80, height: 60, channels: 3, background: '#663399' } })
        .jpeg().toFile(privatePath),
    ])
    await new PhotoGenerator(config).reconcile(['Travel'])
    expect(backend.catalog.map((photo) => photo.sourcePath).sort()).toEqual([
      'Travel/Private/hidden.jpg',
      'Travel/public.jpg',
    ])

    const result = await new PhotoGenerator({
      ...config,
      excludedDirectories: ['Travel/Private'],
    }).reconcile(['Travel'])

    expect(result.changed).toBe(true)
    expect(backend.catalog.map((photo) => photo.sourcePath)).toEqual(['Travel/public.jpg'])
    expect(backend.counters.originalDeletes).toBe(1)
    expect(backend.counters.thumbnailDeletes).toBe(1)
    await expect(stat(privatePath)).resolves.toMatchObject({})
  })

  it('append delta publishes only paths absent from the cached manifest', async () => {
    const { backend, config } = await fixture()
    const manifest: ProductionManifest = {
      version: 2,
      source: 'production-catalog',
      syncedAt: new Date().toISOString(),
      revision: 1,
      entries: [],
    }

    const result = await new PhotoGenerator(config).reconcileDelta(['.'], 'append', manifest, {
      title: 'Featured',
      subtitle: 'Latest',
      photos: [],
    })

    expect(result.changed).toBe(true)
    expect(result.newPhotos).toEqual(['lake.jpg'])
    expect(result.changedPhotos).toEqual([])
    expect(result.removedPhotos).toEqual([])
    expect(backend.catalogReads).toBe(0)
    expect(backend.publishedSources.at(-1)).toEqual(['lake.jpg'])
  })

  it('append delta never replaces an existing source path', async () => {
    const { backend, config, imagePath } = await fixture()
    await new PhotoGenerator(config).reconcile()
    const manifest = manifestFromBackend(backend)
    await sharp({ create: { width: 100, height: 70, channels: 3, background: '#993366' } }).jpeg().toFile(imagePath)
    const publications = backend.counters.publications

    const result = await new PhotoGenerator(config).reconcileDelta(['.'], 'append', manifest, {
      title: 'Featured',
      subtitle: 'Latest',
      photos: [],
    })

    expect(result.changed).toBe(false)
    expect(result.changedPhotos).toEqual([])
    expect(result.removedPhotos).toEqual([])
    expect(backend.counters.publications).toBe(publications)
  })

  it('full delta skips unchanged files using the saved metadata signature', async () => {
    const { backend, config } = await fixture()
    await new PhotoGenerator(config).reconcile()
    const manifest = manifestFromBackend(backend)
    const publications = backend.counters.publications
    const uploads = backend.counters.originalUploads

    const result = await new PhotoGenerator(config).reconcileDelta(['.'], 'full', manifest, {
      title: 'Featured',
      subtitle: 'Latest',
      photos: [],
    })

    expect(result.changed).toBe(false)
    expect(result.newPhotos).toEqual([])
    expect(result.changedPhotos).toEqual([])
    expect(result.removedPhotos).toEqual([])
    expect(backend.counters.publications).toBe(publications)
    expect(backend.counters.originalUploads).toBe(uploads)
    expect(backend.failCalls).toBe(0)
  })

  it('full delta hashes and stages a timestamp-changed file', async () => {
    const { backend, config, imagePath } = await fixture()
    await new PhotoGenerator(config).reconcile()
    const manifest = manifestFromBackend(backend)
    const before = backend.counters.publications
    const timestamp = new Date(Date.now() + 10_000)
    await utimes(imagePath, timestamp, timestamp)

    const result = await new PhotoGenerator(config).reconcileDelta(['.'], 'full', manifest, {
      title: 'Featured',
      subtitle: 'Latest',
      photos: [],
    })

    expect(result.changed).toBe(true)
    expect(result.changedPhotos).toEqual(['lake.jpg'])
    expect(backend.counters.publications).toBe(before + 1)
    expect(backend.publishedSources.at(-1)).toEqual(['lake.jpg'])
  })

  it('full delta stages every manifest path absent from the included local tree', async () => {
    const { backend, config, imagePath } = await fixture()
    await new PhotoGenerator(config).reconcile()
    const manifest = manifestFromBackend(backend)
    await rm(imagePath)

    const result = await new PhotoGenerator(config).reconcileDelta(['.'], 'full', manifest, {
      title: 'Featured',
      subtitle: 'Latest',
      photos: [],
    })

    expect(result.removedPhotos).toEqual(['lake.jpg'])
    expect(backend.catalog).toHaveLength(0)
    expect(backend.counters.originalDeletes).toBe(1)
    expect(backend.counters.thumbnailDeletes).toBe(1)
  })

  it('full delta keeps manifest paths outside the requested directories', async () => {
    const { backend, config, directory } = await fixture()
    const targetDirectory = join(directory, 'Washington', 'Bellingham')
    await mkdir(targetDirectory, { recursive: true })
    await sharp({ create: { width: 80, height: 60, channels: 3, background: '#336699' } })
      .jpeg().toFile(join(targetDirectory, 'target.jpg'))
    await new PhotoGenerator(config).reconcile()
    const manifest = manifestFromBackend(backend)

    const result = await new PhotoGenerator(config).reconcileDelta(['Washington/Bellingham'], 'full', manifest, {
      title: 'Featured',
      subtitle: 'Latest',
      photos: [],
    })

    expect(result.removedPhotos).toEqual([])
    expect(backend.catalog.map((photo) => photo.sourcePath).sort()).toEqual([
      'Washington/Bellingham/target.jpg',
      'lake.jpg',
    ])
  })

  it('full delta removes excluded production paths while retaining local files', async () => {
    const { backend, config, directory } = await fixture()
    const privateDirectory = join(directory, 'Travel', 'Private')
    const privatePath = join(privateDirectory, 'hidden.jpg')
    await mkdir(privateDirectory, { recursive: true })
    await sharp({ create: { width: 80, height: 60, channels: 3, background: '#663399' } }).jpeg().toFile(privatePath)
    await new PhotoGenerator(config).reconcile(['Travel'])
    const manifest = manifestFromBackend(backend)

    const result = await new PhotoGenerator({ ...config, excludedDirectories: ['Travel/Private'] })
      .reconcileDelta(['Travel'], 'full', manifest, {
        title: 'Featured',
        subtitle: 'Latest',
        photos: [],
      })

    expect(result.removedPhotos).toEqual(['Travel/Private/hidden.jpg'])
    expect(backend.catalog.some((photo) => photo.sourcePath === 'Travel/Private/hidden.jpg')).toBe(false)
    await expect(stat(privatePath)).resolves.toMatchObject({})
  })

  it('rejects a stale delta before uploading media', async () => {
    const { backend, config } = await fixture()
    await new PhotoGenerator(config).reconcile()
    const manifest = manifestFromBackend(backend)
    const stale = { ...manifest, revision: manifest.revision - 1 }
    const uploads = backend.counters.originalUploads
    const timestamp = new Date(Date.now() + 10_000)
    await utimes(join(config.imageDirectory, 'lake.jpg'), timestamp, timestamp)

    await expect(new PhotoGenerator(config).reconcileDelta(['.'], 'full', stale, {
      title: 'Featured',
      subtitle: 'Latest',
      photos: [],
    })).rejects.toThrow('catalog revision is stale')
    expect(backend.counters.originalUploads).toBe(uploads)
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
