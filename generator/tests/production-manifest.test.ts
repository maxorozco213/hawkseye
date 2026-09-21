import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { once } from 'node:events'
import { afterEach, describe, expect, it } from 'vitest'
import {
  formatInventorySummary,
  inventoryAgainstManifest,
  loadProductionManifest,
  manifestRevision,
  mergeProductionManifest,
  requireManifestRevision,
  refreshProductionManifest,
  type ProductionManifest,
} from '../src/publishing/production-manifest.js'

const temporaryDirectories: string[] = []
const execFileAsync = promisify(execFile)
const generatorDirectory = fileURLToPath(new URL('..', import.meta.url))

async function temporaryDirectory() {
  const directory = await mkdtemp(join(tmpdir(), 'production-manifest-test-'))
  temporaryDirectories.push(directory)
  return directory
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, {
    recursive: true,
    force: true,
  })))
})

describe('production manifest inventory', () => {
  it('counts nested local paths absent from production as new photos', async () => {
    const photoRoot = await temporaryDirectory()
    await mkdir(join(photoRoot, 'California', 'Trips'), { recursive: true })
    await Promise.all([
      writeFile(join(photoRoot, 'California', 'existing.jpg'), ''),
      writeFile(join(photoRoot, 'California', 'Trips', 'new.jpg'), ''),
    ])
    const manifest: ProductionManifest = {
      version: 1,
      source: 'production-catalog',
      syncedAt: '2026-08-30T12:00:00.000Z',
      sourcePaths: ['California/existing.jpg'],
    }

    await expect(inventoryAgainstManifest(photoRoot, ['California'], manifest)).resolves.toEqual([
      {
        target: 'California',
        localPhotos: 2,
        newPhotos: 1,
        productionRemovals: 0,
      },
    ])
  })

  it('skips excluded subtrees and counts matching production removals', async () => {
    const photoRoot = await temporaryDirectory()
    await mkdir(join(photoRoot, 'California', 'Private'), { recursive: true })
    await Promise.all([
      writeFile(join(photoRoot, 'California', 'public.jpg'), ''),
      writeFile(join(photoRoot, 'California', 'Private', 'hidden.jpg'), ''),
    ])
    const manifest: ProductionManifest = {
      version: 1,
      source: 'production-catalog',
      syncedAt: '2026-08-30T12:00:00.000Z',
      sourcePaths: [
        'California/public.jpg',
        'California/Private/hidden.jpg',
      ],
    }

    await expect(inventoryAgainstManifest(
      photoRoot,
      ['California'],
      manifest,
      new Set(['California/Private']),
    )).resolves.toEqual([
      {
        target: 'California',
        localPhotos: 1,
        newPhotos: 0,
        productionRemovals: 1,
      },
    ])
  })

  it('refreshes a sorted production snapshot from the complete catalog', async () => {
    const stateDirectory = await temporaryDirectory()

    const refreshed = await refreshProductionManifest(
      stateDirectory,
      async () => [
        { key: 'travel-b', sourcePath: 'Travel/b.jpg' },
        { key: 'california-a', sourcePath: 'California/a.jpg' },
        { key: 'duplicate', sourcePath: 'Travel/b.jpg' },
        { key: 'legacy-without-source-path' },
      ],
      new Date('2026-08-30T13:00:00.000Z'),
    )

    expect(refreshed).toEqual({
      version: 1,
      source: 'production-catalog',
      syncedAt: '2026-08-30T13:00:00.000Z',
      sourcePaths: ['California/a.jpg', 'Travel/b.jpg'],
    })
    await expect(loadProductionManifest(stateDirectory)).resolves.toEqual(refreshed)
  })

  it('preserves the prior snapshot when the production catalog is invalid', async () => {
    const stateDirectory = await temporaryDirectory()
    const prior = await refreshProductionManifest(
      stateDirectory,
      async () => [{ key: 'existing', sourcePath: 'Family/existing.jpg' }],
      new Date('2026-08-30T13:00:00.000Z'),
    )

    await expect(refreshProductionManifest(
      stateDirectory,
      async () => [{ key: 'invalid', sourcePath: '../outside.jpg' }],
      new Date('2026-08-30T14:00:00.000Z'),
    )).rejects.toThrow('invalid production catalog source path: ../outside.jpg')
    await expect(loadProductionManifest(stateDirectory)).resolves.toEqual(prior)
  })

  it('rejects a malformed local production snapshot', async () => {
    const stateDirectory = await temporaryDirectory()
    await writeFile(
      join(stateDirectory, 'production-manifest.json'),
      JSON.stringify({ version: 1, source: 'production-catalog', sourcePaths: 'not-an-array' }),
    )

    await expect(loadProductionManifest(stateDirectory)).rejects.toThrow(
      'local production manifest is invalid',
    )
  })

  it('loads revisioned compact entries and rejects a path-only manifest for publishing', async () => {
    const stateDirectory = await temporaryDirectory()
    const manifest: ProductionManifest = {
      version: 2,
      source: 'production-catalog',
      syncedAt: '2026-08-30T15:00:00.000Z',
      revision: 12,
      entries: [{
        sourcePath: 'Travel/photo.jpg',
        originalKey: 'library/Travel/photo.jpg',
        thumbnailKey: 'thumbnails/v1/photo.webp',
        fingerprint: 'fingerprint',
        thumbnailVersion: 'sharp-webp-v1',
      }],
    }
    await writeFile(join(stateDirectory, 'production-manifest.json'), JSON.stringify(manifest))
    await expect(loadProductionManifest(stateDirectory)).resolves.toEqual(manifest)
    expect(manifestRevision(manifest)).toBe(12)
    expect(requireManifestRevision(manifest)).toBe(12)
    const pathOnly: ProductionManifest = {
      version: 1,
      source: 'production-catalog',
      syncedAt: manifest.syncedAt,
      sourcePaths: ['Travel/photo.jpg'],
    }
    expect(manifestRevision(pathOnly)).toBeUndefined()
    expect(() => requireManifestRevision(pathOnly)).toThrow('run --sync-manifest')
  })

  it('merges confirmed delta entries and removals at the returned revision', async () => {
    const stateDirectory = await temporaryDirectory()
    const prior: ProductionManifest = {
      version: 2,
      source: 'production-catalog',
      syncedAt: '2026-08-30T15:00:00.000Z',
      revision: 12,
      entries: [{
        sourcePath: 'Travel/old.jpg',
        originalKey: 'library/Travel/old.jpg',
        thumbnailKey: 'thumbnails/v1/old.webp',
        fingerprint: 'old',
        thumbnailVersion: 'sharp-webp-v1',
      }],
    }
    const merged = await mergeProductionManifest(stateDirectory, prior, [{
      sourcePath: 'Travel/new.jpg',
      originalKey: 'library/Travel/new.jpg',
      thumbnailKey: 'thumbnails/v1/new.webp',
      fingerprint: 'new',
      thumbnailVersion: 'sharp-webp-v1',
    }], ['Travel/old.jpg'], 13, new Date('2026-08-30T16:00:00.000Z'))
    expect(merged).toEqual({
      version: 2,
      source: 'production-catalog',
      syncedAt: '2026-08-30T16:00:00.000Z',
      revision: 13,
      entries: [{
        sourcePath: 'Travel/new.jpg',
        originalKey: 'library/Travel/new.jpg',
        thumbnailKey: 'thumbnails/v1/new.webp',
        fingerprint: 'new',
        thumbnailVersion: 'sharp-webp-v1',
      }],
    })
    await expect(loadProductionManifest(stateDirectory)).resolves.toEqual(merged)
  })

  it('formats per-folder and total offline new-photo counts', () => {
    const manifest: ProductionManifest = {
      version: 1,
      source: 'production-catalog',
      syncedAt: '2026-08-30T15:00:00.000Z',
      sourcePaths: ['California/existing.jpg'],
    }

    expect(formatInventorySummary(manifest, [
      {
        target: 'California',
        localPhotos: 2,
        newPhotos: 1,
        productionRemovals: 1,
      },
      {
        target: 'Family',
        localPhotos: 3,
        newPhotos: 0,
        productionRemovals: 0,
      },
    ])).toEqual([
      'Production manifest synced: 2026-08-30T15:00:00.000Z',
      '  California: 2 local, 1 new, 1 production removal',
      '  Family: 3 local, 0 new, 0 production removals',
      '  Total: 5 local, 1 new, 1 production removal',
    ])
  })

  it('synchronizes the local manifest from the production catalog endpoint', async () => {
    const stateDirectory = await temporaryDirectory()
    const server = createServer((request, response) => {
      if (request.url !== '/private/v1/catalog/manifest') {
        response.writeHead(404).end()
        return
      }
      response.setHeader('Content-Type', 'application/json')
      response.end(JSON.stringify({
        revision: 4,
        photos: [
          {
            sourcePath: 'Travel/new.jpg',
            originalKey: 'library/Travel/new.jpg',
            thumbnailKey: 'thumbnails/v1/travel.webp',
            fingerprint: 'travel-fingerprint',
            thumbnailVersion: 'sharp-webp-v1',
          },
          {
            sourcePath: 'Family/existing.jpg',
            originalKey: 'library/Family/existing.jpg',
            thumbnailKey: 'thumbnails/v1/family.webp',
            fingerprint: 'family-fingerprint',
            thumbnailVersion: 'sharp-webp-v1',
          },
        ],
      }))
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')

    try {
      const address = server.address() as AddressInfo
      const result = await execFileAsync(process.execPath, [
        '--import',
        'tsx',
        'src/cli/sync-production-manifest.ts',
      ], {
        cwd: generatorDirectory,
        env: {
          ...process.env,
          GENERATOR_BACKEND_URL: `http://127.0.0.1:${address.port}`,
          GENERATOR_STATE_DIRECTORY: stateDirectory,
          SITE_PASSWORD: 'test-password',
        },
      })

      expect(result.stdout).toContain('Production manifest synchronized: 2 photos')
      await expect(loadProductionManifest(stateDirectory)).resolves.toMatchObject({
        revision: 4,
        entries: [
          { sourcePath: 'Family/existing.jpg', fingerprint: 'family-fingerprint' },
          { sourcePath: 'Travel/new.jpg', fingerprint: 'travel-fingerprint' },
        ],
      })
    } finally {
      server.close()
      await once(server, 'close')
    }
  })

  it('preserves the local manifest when production returns a malformed catalog', async () => {
    const stateDirectory = await temporaryDirectory()
    const prior = await refreshProductionManifest(
      stateDirectory,
      async () => [{ key: 'existing', sourcePath: 'Family/existing.jpg' }],
      new Date('2026-08-30T13:00:00.000Z'),
    )
    const server = createServer((_request, response) => {
      response.setHeader('Content-Type', 'application/json')
      response.end('{}')
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')

    try {
      const address = server.address() as AddressInfo
      await expect(execFileAsync(process.execPath, [
        '--import',
        'tsx',
        'src/cli/sync-production-manifest.ts',
      ], {
        cwd: generatorDirectory,
        env: {
          ...process.env,
          GENERATOR_BACKEND_URL: `http://127.0.0.1:${address.port}`,
          GENERATOR_STATE_DIRECTORY: stateDirectory,
          SITE_PASSWORD: 'test-password',
        },
      })).rejects.toMatchObject({
        stderr: expect.stringContaining('backend returned an invalid response'),
      })
      await expect(loadProductionManifest(stateDirectory)).resolves.toEqual(prior)
    } finally {
      server.close()
      await once(server, 'close')
    }
  })

  it('preserves the local manifest when production returns a malformed catalog entry', async () => {
    const stateDirectory = await temporaryDirectory()
    const prior = await refreshProductionManifest(
      stateDirectory,
      async () => [{ key: 'existing', sourcePath: 'Family/existing.jpg' }],
      new Date('2026-08-30T13:00:00.000Z'),
    )
    const server = createServer((_request, response) => {
      response.setHeader('Content-Type', 'application/json')
      response.end(JSON.stringify({
        revision: 4,
        photos: [{ sourcePath: 42 }],
      }))
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')

    try {
      const address = server.address() as AddressInfo
      await expect(execFileAsync(process.execPath, [
        '--import',
        'tsx',
        'src/cli/sync-production-manifest.ts',
      ], {
        cwd: generatorDirectory,
        env: {
          ...process.env,
          GENERATOR_BACKEND_URL: `http://127.0.0.1:${address.port}`,
          GENERATOR_STATE_DIRECTORY: stateDirectory,
          SITE_PASSWORD: 'test-password',
        },
      })).rejects.toMatchObject({
        stderr: expect.stringContaining('backend returned an invalid response'),
      })
      await expect(loadProductionManifest(stateDirectory)).resolves.toEqual(prior)
    } finally {
      server.close()
      await once(server, 'close')
    }
  })
})
