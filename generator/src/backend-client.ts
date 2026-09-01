import type {
  CatalogPhoto,
  GenerationAlbumPayload,
  GenerationPhotoPayload,
  GeneratorConfig,
} from './types.js'

export interface PublishSettings {
  title: string
  subtitle: string
  photos: string[]
}

function isCatalogPhoto(value: unknown): value is CatalogPhoto {
  if (!value || typeof value !== 'object') return false
  const photo = value as Record<string, unknown>
  return typeof photo.key === 'string' && (
    photo.sourcePath === undefined || typeof photo.sourcePath === 'string'
  )
}

export class BackendClient {
  private readonly baseURL: string
  private readonly headers: HeadersInit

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

  async catalog(directory = ''): Promise<CatalogPhoto[]> {
    const query = directory ? `?directory=${encodeURIComponent(directory)}` : ''
    const response = await this.expect(await this.request(`/private/v1/catalog/photos${query}`), 'load catalog')
    const payload = (await response.json()) as { photos?: unknown }
    if (!Array.isArray(payload?.photos) || !payload.photos.every(isCatalogPhoto)) {
      throw new Error('load catalog: backend returned an invalid response')
    }
    return payload.photos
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

  async beginGeneration(id: string, fingerprint: string, expectedPhotos: number, scopePath = '') {
    await this.expect(await this.request('/private/v1/generations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, fingerprint, expectedPhotos, scopePath, status: 'building' }),
    }), 'begin generation')
  }

  async stagePhoto(generationID: string, photoID: string, photo: GenerationPhotoPayload) {
    await this.expect(await this.request(`/private/v1/generations/${encodeURIComponent(generationID)}/photos/${encodeURIComponent(photoID)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(photo),
    }), `stage photo ${photoID}`)
  }

  async stageAlbum(generationID: string, path: string, album: GenerationAlbumPayload) {
    const encodedPath = path.split('/').map(encodeURIComponent).join('/')
    await this.expect(await this.request(`/private/v1/generations/${encodeURIComponent(generationID)}/albums/${encodedPath}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(album),
    }), `stage album ${path}`)
  }

  async publish(generationID: string, featuredPhotos: string[]) {
    return this.publishWithSettings(generationID, {
      title: 'Featured',
      subtitle: 'A little bit of this, a little bit of that.',
      photos: featuredPhotos,
    })
  }

  async publishWithSettings(generationID: string, settings: PublishSettings) {
    await this.expect(await this.request(`/private/v1/generations/${encodeURIComponent(generationID)}/publish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(settings),
    }), `publish generation ${generationID}`)
  }

  async fail(generationID: string, error: unknown) {
    await this.request(`/private/v1/generations/${encodeURIComponent(generationID)}/fail`, {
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
    await this.expect(await this.request(this.pathForKey('/private/v1/originals', key), {
      method: 'PUT',
      headers: { 'Content-Type': contentType, 'Content-Length': String(contents.byteLength) },
      body: contents as unknown as BodyInit,
    }), `upload original ${key}`)
  }

  async uploadThumbnail(key: string, contents: Buffer) {
    await this.expect(await this.request(this.pathForKey('/private/v1/thumbnails', key), {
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
    const response = await this.request(path, { method: 'DELETE' })
    if (response.ok || response.status === 404) return
    await this.expect(response, operation)
  }
}
