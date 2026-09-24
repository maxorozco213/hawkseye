import { createHash } from 'node:crypto'
import { readdir, realpath, stat } from 'node:fs/promises'
import { extname, join, relative, sep } from 'node:path'
import type { DirectoryNode, PhotoEntry, PhotoIndex, PublisherUIConfig } from './types.js'

const supportedExtensions = new Set(['.jpg', '.jpeg', '.png', '.webp', '.avif', '.gif'])

function sourcePath(root: string, absolutePath: string) {
  return relative(root, absolutePath).split(sep).join('/')
}

function excluded(path: string, exclusions: string[]) {
  return exclusions.some((entry) => path === entry || path.startsWith(`${entry}/`))
}

function photoID(path: string) {
  return createHash('sha256').update(path).digest('hex').slice(0, 24)
}

function buildTree(photos: PhotoEntry[], directories: Set<string>, roots: string[]): DirectoryNode[] {
  const children = new Map<string, Set<string>>()
  for (const directory of directories) {
    const parent = directory.includes('/') ? directory.slice(0, directory.lastIndexOf('/')) : ''
    const values = children.get(parent) ?? new Set<string>()
    values.add(directory)
    children.set(parent, values)
  }
  const directCounts = new Map<string, number>()
  for (const photo of photos) directCounts.set(photo.directory, (directCounts.get(photo.directory) ?? 0) + 1)
  const node = (path: string): DirectoryNode => {
    const nested = [...(children.get(path) ?? [])].sort().map(node)
    const directPhotos = directCounts.get(path) ?? 0
    return {
      id: photoID(`directory:${path}`),
      name: path.split('/').at(-1) ?? path,
      path,
      directPhotos,
      totalPhotos: directPhotos + nested.reduce((total, child) => total + child.totalPhotos, 0),
      children: nested,
    }
  }
  return roots.filter((root) => directories.has(root)).sort().map(node)
}

export async function buildPhotoIndex(config: PublisherUIConfig): Promise<PhotoIndex> {
  const root = await realpath(config.photoRoot)
  const photos: PhotoEntry[] = []
  const errors: PhotoIndex['errors'] = []
  const directories = new Set<string>()

  async function visit(absoluteDirectory: string) {
    const directory = sourcePath(root, absoluteDirectory)
    if (directory !== '.' && excluded(directory, config.excludedDirectories)) return
    directories.add(directory === '.' ? '' : directory)
    let entries
    try {
      entries = await readdir(absoluteDirectory, { withFileTypes: true })
    } catch (error) {
      errors.push({ path: directory, error: String(error) })
      return
    }
    for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
      if (entry.name.startsWith('.')) continue
      const absolutePath = join(absoluteDirectory, entry.name)
      const path = sourcePath(root, absolutePath)
      if (entry.isSymbolicLink()) {
        try {
          const canonical = await realpath(absolutePath)
          const rel = relative(root, canonical)
          if (rel === '..' || rel.startsWith(`..${sep}`)) errors.push({ path, error: 'symlink escapes photo root' })
        } catch (error) {
          errors.push({ path, error: String(error) })
        }
        continue
      }
      if (entry.isDirectory()) {
        await visit(absolutePath)
        continue
      }
      if (!entry.isFile() || !supportedExtensions.has(extname(entry.name).toLowerCase())) continue
      const details = await stat(absolutePath)
      const directoryPath = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
      photos.push({ id: photoID(path), sourcePath: path, name: entry.name, directory: directoryPath, absolutePath, size: details.size, modifiedAtMs: details.mtimeMs })
    }
  }

  for (const directory of config.includedDirectories) {
    const absolute = join(root, directory)
    try {
      const canonical = await realpath(absolute)
      const rel = relative(root, canonical)
      if (rel === '..' || rel.startsWith(`..${sep}`)) throw new Error('configured directory escapes photo root')
      await visit(canonical)
    } catch (error) {
      errors.push({ path: directory, error: String(error) })
    }
  }
  photos.sort((left, right) => left.sourcePath.localeCompare(right.sourcePath))
  return {
    root,
    photos,
    byID: new Map(photos.map((photo) => [photo.id, photo])),
    byPath: new Map(photos.map((photo) => [photo.sourcePath, photo])),
    tree: buildTree(photos, directories, config.includedDirectories),
    errors,
  }
}
