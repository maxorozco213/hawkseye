import type {
  CatalogPhoto,
  GenerationAlbumPayload,
  GenerationPhotoPayload,
  GeneratorConfig,
} from './types.js'

export class BackendClient {
  private readonly baseURL: string
  private readonly headers: HeadersInit

  constructor(private readonly config: GeneratorConfig) {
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
    const payload = (await response.json()) as { photos?: CatalogPhoto[] }
    return payload.photos ?? []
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
    await this.expect(await this.request(`/private/v1/generations/${encodeURIComponent(generationID)}/publish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Featured',
        subtitle: 'A little bit of this, a little bit of that.',
        photos: featuredPhotos,
      }),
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
