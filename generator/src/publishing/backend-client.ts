import { setTimeout as delay } from 'node:timers/promises'

import type {
  CatalogManifest,
  CatalogPhoto,
  GenerationAlbumPayload,
  GenerationPhotoPayload,
  GeneratorConfig,
  GenerationMode,
} from '../shared/types.js'

export interface PublishSettings {
  title: string
  subtitle: string
  photos: string[]
}

interface PublicationLease {
  token: string
  expiresAt: string
}

const publicationLeaseHeader = 'X-Photo-Publication-Lease'
const publicationLeaseRenewalMilliseconds = 30_000
const publicationLeaseRequestTimeoutMilliseconds = 5_000
const publicationLeaseReleaseAttempts = 3

function isCatalogPhoto(value: unknown): value is CatalogPhoto {
  if (!value || typeof value !== 'object') return false
  const photo = value as Record<string, unknown>
  return typeof photo.key === 'string' && (
    photo.sourcePath === undefined || typeof photo.sourcePath === 'string'
  )
}

function isCatalogManifestEntry(value: unknown): value is CatalogManifest['photos'][number] {
  if (!value || typeof value !== 'object') return false
  const entry = value as Record<string, unknown>
  if (typeof entry.sourcePath !== 'string' || entry.sourcePath === '') return false
  return ['originalKey', 'thumbnailKey', 'fingerprint', 'thumbnailVersion']
    .every((field) => entry[field] === undefined || typeof entry[field] === 'string')
}

function isCatalogManifest(value: unknown): value is CatalogManifest {
  if (!value || typeof value !== 'object') return false
  const manifest = value as Record<string, unknown>
  return Number.isSafeInteger(manifest.revision)
    && Number(manifest.revision) >= 1
    && Array.isArray(manifest.photos)
    && manifest.photos.every(isCatalogManifestEntry)
}

export class BackendClient {
  private readonly baseURL: string
  private readonly headers: HeadersInit
  private publicationLeaseToken: string | undefined
  private publicationLeaseFailure: Error | undefined

  constructor(config: Pick<GeneratorConfig, 'backendURL' | 'sitePassword'>) {
    this.baseURL = config.backendURL.replace(/\/$/, '')
    this.headers = {
      'X-Portfolio-Password': config.sitePassword,
    }
  }

  private pathForKey(prefix: string, key: string) {
    return `${prefix}/${key.split('/').map(encodeURIComponent).join('/')}`
  }

  private async request(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(this.headers)
    new Headers(init.headers).forEach((value, key) => headers.set(key, value))
    const response = await fetch(`${this.baseURL}${path}`, { ...init, headers })
    return response
  }

  private async expect(response: Response, operation: string) {
    if (response.ok) return response
    const body = await response.text().catch(() => '')
    throw new Error(`${operation}: ${response.status} ${body}`.trim())
  }

  private async mutation(path: string, init: RequestInit): Promise<Response> {
    if (this.publicationLeaseFailure) throw this.publicationLeaseFailure
    if (!this.publicationLeaseToken) {
      throw new Error('publication lease is required for backend writes')
    }
    const headers = new Headers(init.headers)
    headers.set(publicationLeaseHeader, this.publicationLeaseToken)
    return this.request(path, { ...init, headers })
  }

  private async publicationLease(response: Promise<Response>, operation: string): Promise<PublicationLease> {
    const payload = await (await this.expect(await response, operation)).json() as Partial<PublicationLease>
    if (
      typeof payload.token !== 'string'
      || payload.token === ''
      || typeof payload.expiresAt !== 'string'
      || !Number.isFinite(Date.parse(payload.expiresAt))
    ) {
      throw new Error(`${operation}: backend returned an invalid response`)
    }
    return { token: payload.token, expiresAt: payload.expiresAt }
  }

  private acquirePublicationLease() {
    return this.publicationLease(
      this.request('/private/v1/publication-lease', {
        method: 'POST',
        signal: AbortSignal.timeout(publicationLeaseRequestTimeoutMilliseconds),
      }),
      'acquire publication lease',
    )
  }

  private renewPublicationLease(token: string) {
    return this.publicationLease(
      this.request('/private/v1/publication-lease', {
        method: 'PUT',
        headers: { [publicationLeaseHeader]: token },
        signal: AbortSignal.timeout(publicationLeaseRequestTimeoutMilliseconds),
      }),
      'renew publication lease',
    )
  }

  private async releasePublicationLease(token: string) {
    let lastError: unknown
    for (let attempt = 1; attempt <= publicationLeaseReleaseAttempts; attempt += 1) {
      try {
        const response = await this.request('/private/v1/publication-lease', {
          method: 'DELETE',
          headers: { [publicationLeaseHeader]: token },
          signal: AbortSignal.timeout(publicationLeaseRequestTimeoutMilliseconds),
        })
        if (response.ok || response.status === 409) return
        await this.expect(response, 'release publication lease')
      } catch (error) {
        lastError = error
      }
      if (attempt < publicationLeaseReleaseAttempts) await delay(attempt * 100)
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError))
  }

  async withPublicationLease<T>(
    operation: () => Promise<T>,
    reportReleaseFailure: (error: unknown) => void = () => undefined,
  ): Promise<T> {
    if (this.publicationLeaseToken) return operation()

    const lease = await this.acquirePublicationLease()
    this.publicationLeaseToken = lease.token
    this.publicationLeaseFailure = undefined
    let pendingRenewal = Promise.resolve()
    const renewalTimer = setInterval(() => {
      pendingRenewal = pendingRenewal.then(async () => {
        if (this.publicationLeaseFailure) return
        try {
          await this.renewPublicationLease(lease.token)
        } catch (error) {
          this.publicationLeaseFailure = error instanceof Error
            ? error
            : new Error(String(error))
        }
      })
    }, publicationLeaseRenewalMilliseconds)
    renewalTimer.unref()

    try {
      return await operation()
    } finally {
      clearInterval(renewalTimer)
      await pendingRenewal
      try {
        await this.releasePublicationLease(lease.token)
      } catch (error) {
        reportReleaseFailure(error)
      } finally {
        this.publicationLeaseToken = undefined
        this.publicationLeaseFailure = undefined
      }
    }
  }

  async catalog(directory = ''): Promise<CatalogPhoto[]> {
    const query = directory ? `?directory=${encodeURIComponent(directory)}` : ''
    const response = await this.expect(await this.request(`/private/v1/catalog/photos${query}`), 'load catalog')
    const payload = (await response.json()) as { photos?: unknown }
    if (!Array.isArray(payload?.photos) || !payload.photos.every(isCatalogPhoto)) {
      throw new Error('load catalog: backend returned an invalid response')
    }
    return payload.photos
  }

  async updatePhotoMetadata(update: { sourcePath: string; fingerprint: string; capturedAt?: string; metadata: Record<string, string[]> }) {
    await this.expect(await this.mutation('/private/v1/catalog/photo-metadata', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(update),
    }), `refresh metadata ${update.sourcePath}`)
  }

  async catalogManifest(): Promise<CatalogManifest> {
    const response = await this.expect(
      await this.request('/private/v1/catalog/manifest'),
      'load catalog manifest',
    )
    const payload = await response.json() as unknown
    if (!isCatalogManifest(payload)) {
      throw new Error('load catalog manifest: backend returned an invalid response')
    }
    return payload
  }

  async siteSettings(): Promise<PublishSettings> {
    const response = await this.expect(
      await this.request('/api/v1/portfolio/home?page=1&pageSize=1'),
      'load site settings',
    )
    const payload = (await response.json()) as { settings?: Partial<PublishSettings> }
    const settings = payload.settings
    if (!settings || !Array.isArray(settings.photos)) {
      throw new Error('load site settings: backend returned an invalid response')
    }
    return {
      title: typeof settings.title === 'string' && settings.title ? settings.title : 'Featured',
      subtitle: typeof settings.subtitle === 'string'
        ? settings.subtitle
        : 'A little bit of this, a little bit of that.',
      photos: settings.photos.filter((path): path is string => typeof path === 'string'),
    }
  }

  async updateSiteSettings(settings: PublishSettings) {
    await this.expect(await this.mutation('/private/v1/site-settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(settings),
    }), 'update site settings')
  }

  async beginGeneration(
    id: string,
    fingerprint: string,
    expectedPhotos: number,
    scopePath = '',
    options: {
      mode?: GenerationMode
      expectedCatalogRevision?: number
      expectedDeletions?: number
    } = {},
  ) {
    const mode = options.mode ?? 'replace'
    await this.expect(await this.mutation('/private/v1/generations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id,
        fingerprint,
        expectedPhotos,
        scopePath,
        status: 'building',
        mode,
        expectedCatalogRevision: options.expectedCatalogRevision,
        expectedDeletions: options.expectedDeletions ?? 0,
      }),
    }), 'begin generation')
  }

  async stagePhoto(generationID: string, photoID: string, photo: GenerationPhotoPayload) {
    await this.expect(await this.mutation(`/private/v1/generations/${encodeURIComponent(generationID)}/photos/${encodeURIComponent(photoID)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...photo, capturedAt: photo.date }),
    }), `stage photo ${photoID}`)
  }

  async stageAlbum(generationID: string, path: string, album: GenerationAlbumPayload) {
    const encodedPath = path.split('/').map(encodeURIComponent).join('/')
    await this.expect(await this.mutation(`/private/v1/generations/${encodeURIComponent(generationID)}/albums/${encodedPath}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(album),
    }), `stage album ${path}`)
  }

  async stageDeletion(generationID: string, sourcePath: string) {
    await this.expect(await this.mutation(`/private/v1/generations/${encodeURIComponent(generationID)}/deletions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sourcePath }),
    }), `stage deletion ${sourcePath}`)
  }

  async publish(generationID: string, featuredPhotos: string[]) {
    return this.publishWithSettings(generationID, {
      title: 'Featured',
      subtitle: 'A little bit of this, a little bit of that.',
      photos: featuredPhotos,
    })
  }

  async publishWithSettings(generationID: string, settings: PublishSettings) {
    const response = await this.expect(await this.mutation(`/private/v1/generations/${encodeURIComponent(generationID)}/publish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(settings),
    }), `publish generation ${generationID}`)
    const payload = await response.json().catch(() => undefined) as { revision?: unknown } | undefined
    if (!payload || !Number.isSafeInteger(payload.revision) || Number(payload.revision) < 1) {
      throw new Error(`publish generation ${generationID}: backend returned an invalid response`)
    }
    return { revision: Number(payload.revision) }
  }

  async fail(generationID: string, error: unknown) {
    await this.mutation(`/private/v1/generations/${encodeURIComponent(generationID)}/fail`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: String(error) }),
    }).catch(() => undefined)
  }

  async headOriginal(key: string) {
    return (await this.request(this.pathForKey('/private/v1/originals', key), { method: 'HEAD' })).ok
  }

  async headThumbnail(key: string) {
    return (await this.request(this.pathForKey('/private/v1/thumbnails', key), { method: 'HEAD' })).ok
  }

  async uploadOriginal(key: string, contents: Buffer, contentType: string) {
    await this.expect(await this.mutation(this.pathForKey('/private/v1/originals', key), {
      method: 'PUT',
      headers: { 'Content-Type': contentType, 'Content-Length': String(contents.byteLength) },
      body: contents as unknown as BodyInit,
    }), `upload original ${key}`)
  }

  async uploadThumbnail(key: string, contents: Buffer) {
    await this.expect(await this.mutation(this.pathForKey('/private/v1/thumbnails', key), {
      method: 'PUT',
      headers: { 'Content-Type': 'image/webp', 'Content-Length': String(contents.byteLength) },
      body: contents as unknown as BodyInit,
    }), `upload thumbnail ${key}`)
  }

  async deleteOriginal(key: string) {
    await this.delete(this.pathForKey('/private/v1/originals', key), `delete original ${key}`)
  }

  async deleteThumbnail(key: string) {
    await this.delete(this.pathForKey('/private/v1/thumbnails', key), `delete thumbnail ${key}`)
  }

  private async delete(path: string, operation: string) {
    const response = await this.mutation(path, { method: 'DELETE' })
    if (response.ok || response.status === 404) return
    await this.expect(response, operation)
  }
}
