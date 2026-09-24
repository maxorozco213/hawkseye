import { createHash } from 'node:crypto'
import { basename, dirname, extname, join, relative, sep } from 'node:path'
import type { AlbumRef, PhotoSidecar } from '../../shared/types.js'
import { knownSidecarFields } from './constants.js'

export function directoryPath(sourceRelativePath: string): string {
  const separator = sourceRelativePath.lastIndexOf('/')
  return separator < 0 ? '' : sourceRelativePath.slice(0, separator)
}

export function relativePath(root: string, sourcePath: string): string {
  return relative(root, sourcePath).split(sep).join('/')
}

export function sidecarCandidates(sourcePath: string): string[] {
  const extension = extname(sourcePath)
  return [
    `${sourcePath}.json`,
    join(dirname(sourcePath), `${basename(sourcePath, extension)}.json`),
  ]
}

export function cleanList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return [...new Set(value.filter((entry): entry is string => typeof entry === 'string').map((entry) => entry.trim()).filter(Boolean))]
}

export function slugify(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'untitled'
}

export function titleFromName(value: string): string {
  const extension = extname(value)
  const name = extension ? value.slice(0, -extension.length) : value
  return name.split(/[-_]+/).filter(Boolean).map((word) => word[0]?.toUpperCase() + word.slice(1)).join(' ') || 'Untitled'
}

export function photoID(sourceRelativePath: string): string {
  const withoutExtension = sourceRelativePath.slice(0, -extname(sourceRelativePath).length)
  const readable = slugify(withoutExtension)
  const digest = createHash('sha1').update(sourceRelativePath).digest('hex').slice(0, 8)
  return `${readable}-${digest}`
}

export function contentType(format: string): string {
  if (format === 'jpeg') return 'image/jpeg'
  if (format === 'png') return 'image/png'
  if (format === 'webp') return 'image/webp'
  if (format === 'avif') return 'image/avif'
  if (format === 'gif') return 'image/gif'
  return format === 'heif' ? 'image/avif' : `image/${format}`
}

export function extensionMatchesFormat(extension: string, format: string): boolean {
  if (format === 'jpeg') return extension === '.jpg' || extension === '.jpeg'
  if (format === 'heif') return extension === '.avif'
  return extension === `.${format}`
}

export function metadataValues(sidecar: PhotoSidecar): Record<string, string[]> {
  const result: Record<string, string[]> = {}
  for (const [key, value] of Object.entries(sidecar.metadata ?? {})) {
    if (typeof value === 'string') result[key] = [value]
    else if (Array.isArray(value)) result[key] = cleanList(value)
  }
  for (const [key, value] of Object.entries(sidecar)) {
    if (knownSidecarFields.has(key)) continue
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') result[key] = [String(value)]
    else if (Array.isArray(value)) result[key] = cleanList(value)
  }
  return result
}

export function fingerprintSidecar(sidecar: PhotoSidecar): PhotoSidecar {
  const { featured: _featured, ...metadata } = sidecar as PhotoSidecar & { featured?: unknown }
  return metadata
}

export function albumRefs(root: string, sourcePath: string, sidecar: PhotoSidecar): AlbumRef[] {
  const sourceRelativePath = relativePath(root, sourcePath)
  const directoryParts = sourceRelativePath.split('/').slice(0, -1)
  const refs: AlbumRef[] = []
  directoryParts.forEach((part, index) => {
    const parts = directoryParts.slice(0, index + 1)
    refs.push({
      path: parts.map(slugify).join('/'),
      title: titleFromName(part),
      parent: index ? parts.slice(0, -1).map(slugify).join('/') : undefined,
      depth: index,
      source: 'filesystem',
    })
  })
  for (const explicit of cleanList(sidecar.albums)) {
    refs.push({ path: slugify(explicit), title: titleFromName(explicit), depth: 0, source: 'tag' })
  }
  return [...new Map(refs.map((entry) => [entry.path, entry])).values()]
}
