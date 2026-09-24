import { once } from 'node:events'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { afterEach, describe, expect, it } from 'vitest'
import { buildPhotoIndex } from '../src/photo-index.js'
import { ThumbnailCache } from '../src/thumbnails.js'
import { OperationRunner } from '../src/operations.js'
import { createPublisherServer } from '../src/server.js'
import type { PublisherUIConfig } from '../src/types.js'

const roots: string[] = []
afterEach(async () => Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))))

describe('publisher UI server', () => {
  it('serves the tree, photos, thumbnails, and protected featured writes on loopback', async () => {
    const root = await mkdtemp(join(tmpdir(), 'publisher-ui-server-')); roots.push(root)
    const photoRoot = join(root, 'photos'); const stateDirectory = join(root, 'state')
    await Promise.all([mkdir(join(photoRoot, 'Travel'), { recursive: true }), mkdir(stateDirectory)])
    await sharp({ create: { width: 12, height: 8, channels: 3, background: '#d7ff5f' } }).jpeg().toFile(join(photoRoot, 'Travel', 'one.jpg'))
    const config: PublisherUIConfig = { photoRoot, stateDirectory, cacheDirectory: join(root, 'cache'), projectDirectory: root, publisherScript: '/bin/true', includedDirectories: ['Travel'], excludedDirectories: [], port: 0 }
    const index = await buildPhotoIndex(config)
    const operations = new OperationRunner('/bin/true', {})
    const { server, csrfToken } = createPublisherServer({ config, index, thumbnails: new ThumbnailCache(config.cacheDirectory), operations })
    server.listen(0, '127.0.0.1'); await once(server, 'listening')
    const address = server.address(); if (!address || typeof address === 'string') throw new Error('missing address')
    const base = `http://127.0.0.1:${address.port}`
    try {
      const tree = await (await fetch(`${base}/api/v1/tree`)).json() as { tree: Array<{ path: string; totalPhotos: number }> }
      expect(tree.tree[0]).toMatchObject({ path: 'Travel', totalPhotos: 1 })
      const photos = await (await fetch(`${base}/api/v1/photos?directory=Travel`)).json() as { photos: Array<{ id: string; sourcePath: string }> }
      expect(photos.photos[0].sourcePath).toBe('Travel/one.jpg')
      expect((await fetch(`${base}/api/v1/photos/${photos.photos[0].id}/thumbnail`)).headers.get('content-type')).toBe('image/webp')
      expect((await fetch(`${base}/api/v1/featured`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ paths: ['Travel/one.jpg'] }) })).status).toBe(403)
      const saved = await fetch(`${base}/api/v1/featured`, { method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-Publisher-CSRF': csrfToken }, body: JSON.stringify({ paths: ['Travel/one.jpg'] }) })
      expect(saved.status).toBe(200)
    } finally {
      server.close(); await once(server, 'close')
    }
  })
})
