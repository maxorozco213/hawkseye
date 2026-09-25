import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { buildPhotoIndex } from '../src/photo-index.js'
import type { PublisherUIConfig } from '../src/types.js'

const roots: string[] = []
afterEach(async () => Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))))

async function fixture(): Promise<PublisherUIConfig> {
  const root = await mkdtemp(join(tmpdir(), 'publisher-ui-index-')); roots.push(root)
  const photos = join(root, 'photos'); const state = join(root, 'state')
  await Promise.all([mkdir(join(photos, 'Travel', 'Japan'), { recursive: true }), mkdir(join(photos, 'Travel', 'Private'), { recursive: true }), mkdir(join(photos, '.hidden'), { recursive: true }), mkdir(state)])
  await Promise.all([writeFile(join(photos, 'Travel', 'cover.jpg'), ''), writeFile(join(photos, 'Travel', 'Japan', 'one.png'), ''), writeFile(join(photos, 'Travel', 'Private', 'secret.jpg'), ''), writeFile(join(photos, 'Travel', 'notes.txt'), '')])
  return { photoRoot: photos, stateDirectory: state, cacheDirectory: join(root, 'cache'), projectDirectory: root, publisherScript: '/bin/true', includedDirectories: ['Travel'], excludedDirectories: ['Travel/Private'], port: 0 }
}

describe('photo index', () => {
  it('builds the visible local tree with direct and recursive counts', async () => {
    const index = await buildPhotoIndex(await fixture())
    expect(index.photos.map((photo) => photo.sourcePath)).toEqual(['Travel/cover.jpg', 'Travel/Japan/one.png'])
    expect(index.tree[0]).toMatchObject({ path: 'Travel', directPhotos: 1, totalPhotos: 2 })
    expect(index.tree[0].children[0]).toMatchObject({ path: 'Travel/Japan', directPhotos: 1, totalPhotos: 1 })
  })

  it('does not follow symlinks and reports an escape', async () => {
    const config = await fixture(); await symlink('/tmp', join(config.photoRoot, 'Travel', 'escape'))
    const index = await buildPhotoIndex(config)
    expect(index.errors.some((entry) => entry.path === 'Travel/escape' && entry.error.includes('escapes'))).toBe(true)
  })
})
