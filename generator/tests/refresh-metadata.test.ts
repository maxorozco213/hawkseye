import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { it, expect } from 'vitest'
import { refreshMetadata } from '../src/cli/refresh-metadata.js'
import { readSidecar, sourceFingerprint, scanPhoto } from '../src/library/scanner.js'
import type { CatalogPhoto } from '../src/shared/types.js'

it('refreshes metadata once, preserves sidecar overrides and journals the previous data', async () => {
  const root = await mkdtemp(join(tmpdir(), 'photo-exif-'))
  try {
    const path = join(root, 'photo.jpg')
    await sharp({ create: { width: 2, height: 2, channels: 3, background: 'red' } })
      .withExif({ IFD2: { DateTimeOriginal: '2025:05:11 14:30:00', FocalLength: '49.7' } }).jpeg().toFile(path)
    await writeFile(`${path}.json`, JSON.stringify({ date: '2024-01-02T03:04:05Z', metadata: { subject: 'forest' } }))
    const photo: CatalogPhoto = { key: 'original', sourcePath: 'photo.jpg',
      fingerprint: await sourceFingerprint(path, await readSidecar(root, path)), metadata: { existing: ['keep'] } }
    const scanned = await scanPhoto(root, path)
    expect(scanned.date).toBe('2024-01-02T03:04:05Z')
    expect(scanned.metadata.FocalLength).toEqual(['50'])
    let writes = 0
    const client = {
      catalog: async () => [photo],
      withPublicationLease: async <T>(fn: () => Promise<T>) => fn(),
      updatePhotoMetadata: async (update: { capturedAt?: string; metadata: Record<string, string[]> }) => {
        writes++
        photo.capturedAt = update.capturedAt
        photo.metadata = { ...photo.metadata, ...update.metadata }
      },
    }
    const config = { imageDirectory: root, stateDirectory: join(root, '.state'), backendURL: 'http://test',
      sitePassword: 'test', thumbnailVersion: 'test', debounceMilliseconds: 1, logLevel: 'silent' as const }
    expect(await refreshMetadata(config, client)).toEqual({ updated: 1, completed: 0, skipped: 0 })
    expect(photo.capturedAt).toBe('2024-01-02T03:04:05.000Z')
    expect(photo.metadata).toMatchObject({ FocalLength: ['50'], existing: ['keep'], subject: ['forest'] })
    expect(await refreshMetadata(config, client)).toEqual({ updated: 0, completed: 1, skipped: 0 })
    expect(writes).toBe(1)
    const before = JSON.parse((await readFile(join(root, '.state/metadata-refresh-before.jsonl'), 'utf8')).trim())
    expect(before.metadata).toEqual({ existing: ['keep'] })
    // A mismatched source must never mutate the catalog.
    photo.metadata = {}
    photo.fingerprint = 'changed'
    await expect(refreshMetadata(config, client)).rejects.toThrow('1 photos')
    expect(writes).toBe(1)
  } finally { await rm(root, { recursive: true, force: true }) }
})
