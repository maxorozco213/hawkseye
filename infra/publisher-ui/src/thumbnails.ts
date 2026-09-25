import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import sharp from 'sharp'
import type { PhotoEntry } from './types.js'

export class ThumbnailCache {
  private pending = new Map<string, Promise<Buffer>>()
  constructor(private readonly directory: string) {}

  async get(photo: PhotoEntry): Promise<Buffer> {
    const key = createHash('sha256').update(`${photo.sourcePath}\0${photo.size}\0${photo.modifiedAtMs}\0webp-v1`).digest('hex')
    const path = join(this.directory, `${key}.webp`)
    try { return await readFile(path) } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    const existing = this.pending.get(key)
    if (existing) return existing
    const generated = this.generate(photo, path).finally(() => this.pending.delete(key))
    this.pending.set(key, generated)
    return generated
  }

  private async generate(photo: PhotoEntry, path: string) {
    await mkdir(this.directory, { recursive: true })
    const contents = await sharp(photo.absolutePath).rotate().resize({ width: 480, height: 480, fit: 'inside', withoutEnlargement: true }).webp({ quality: 76 }).toBuffer()
    const temporary = `${path}.${process.pid}.${Date.now()}.tmp`
    await writeFile(temporary, contents, { mode: 0o600 })
    await rename(temporary, path)
    return contents
  }
}
