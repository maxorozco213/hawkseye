import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readFeatured, saveFeatured } from '../src/featured.js'
import type { PhotoEntry, PhotoIndex } from '../src/types.js'

const roots: string[] = []
afterEach(async () => Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))))
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'publisher-ui-featured-')); roots.push(root); await mkdir(root, { recursive: true })
  const photo: PhotoEntry = { id: 'one', sourcePath: 'Travel/one.jpg', name: 'one.jpg', directory: 'Travel', absolutePath: join(root, 'Travel/one.jpg'), size: 1, modifiedAtMs: 1 }
  const index: PhotoIndex = { root, photos: [photo], byID: new Map([['one', photo]]), byPath: new Map([[photo.sourcePath, photo]]), tree: [], errors: [] }
  return index
}
describe('featured selection', () => {
  it('reports invalid saved entries without discarding valid order', async () => {
    const index = await fixture(); await writeFile(join(index.root, 'featured.json'), JSON.stringify(['Travel/one.jpg', 'missing.jpg', 'Travel/one.jpg']))
    expect(await readFeatured(index)).toEqual({ paths: ['Travel/one.jpg'], invalid: [{ value: 'missing.jpg', reason: 'photo is missing, excluded, or outside configured folders' }, { value: 'Travel/one.jpg', reason: 'duplicate entry' }], missing: false })
  })
  it('atomically saves a validated selection', async () => {
    const index = await fixture(); await saveFeatured(index, ['Travel/one.jpg'])
    expect(JSON.parse(await readFile(join(index.root, 'featured.json'), 'utf8'))).toEqual(['Travel/one.jpg'])
    await expect(saveFeatured(index, ['missing.jpg'])).rejects.toThrow('invalid featured photo')
  })
})
