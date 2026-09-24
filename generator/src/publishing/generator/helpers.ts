import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { parseExcludedDirectories } from '../../library/exclusions.js'
import { parseLogLevel } from '../../shared/logger.js'
import type {
  CatalogPhoto,
  DiscoveredPhoto,
  GenerationAlbumPayload,
  GeneratorConfig,
  GeneratorPhotoState,
} from '../../shared/types.js'

export async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  mapper: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let nextIndex = 0
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (nextIndex < items.length) {
      const index = nextIndex
      nextIndex += 1
      results[index] = await mapper(items[index], index)
    }
  })
  await Promise.all(workers)
  return results
}

export function statePath(config: GeneratorConfig) {
  return join(config.stateDirectory, 'generator-state.json')
}

export function catalogState(photo: CatalogPhoto, fingerprint: string, sourcePath: string): GeneratorPhotoState {
  return {
    id: photo.photoId || `catalog-${photo.key}`,
    sourcePath,
    sourceFingerprint: fingerprint,
    originalKey: photo.originalKey || photo.key,
    thumbnailKey: photo.thumbnailKey || '',
    width: photo.width || 1,
    height: photo.height || 1,
    contentType: 'image/jpeg',
    size: photo.size || 0,
    thumbnailVersion: photo.thumbnailVersion || '',
    originalUploaded: true,
    thumbnailUploaded: Boolean(photo.thumbnailKey),
    fileSize: photo.size || 0,
  }
}

export function sameFingerprint(value: GeneratorPhotoState | undefined, fingerprint: string) {
  return value?.sourceFingerprint === fingerprint
}

function metadataArrays(metadata: Record<string, string | string[]>): Record<string, string[]> {
  return Object.fromEntries(Object.entries(metadata).map(([key, value]) => [key, Array.isArray(value) ? value : [value]]))
}

export function photoPayload(photo: DiscoveredPhoto) {
  return {
    sourcePath: photo.sourceRelativePath,
    originalKey: photo.originalKey,
    thumbnailKey: photo.thumbnailKey,
    fingerprint: photo.sourceFingerprint,
    width: photo.width,
    height: photo.height,
    thumbnailVersion: photo.thumbnailVersion,
    title: photo.title,
    alt: photo.alt,
    date: photo.date,
    location: photo.location,
    type: photo.type,
    contentType: photo.contentType,
    size: photo.size,
    tags: photo.tags,
    albums: photo.albums,
    metadata: metadataArrays(photo.metadata),
  }
}

export function albumPayload(photoList: DiscoveredPhoto[], path: string): GenerationAlbumPayload {
  const entries = photoList.filter((photo) => photo.albums.includes(path))
  const reference = entries[0]?.albumRefs.find((album) => album.path === path)
  const dates = entries.map((photo) => photo.date).filter((date): date is string => Boolean(date)).sort()
  return {
    title: reference?.title || path.split('/').at(-1) || path,
    parent: reference?.parent,
    description: `Photos from ${path.split('/').join(' / ')}`,
    date: dates.at(-1),
    coverKey: entries[0]?.thumbnailKey || '',
    depth: reference?.depth || 0,
    featured: false,
    source: reference?.source || 'filesystem',
    tags: [],
  }
}

export function sourceInScope(sourcePath: string, scopePath: string) {
  if (scopePath === '') return true
  if (scopePath === '.') return !sourcePath.includes('/')
  return sourcePath === scopePath || sourcePath.startsWith(`${scopePath}/`)
}

export function directoryInScope(directory: string, scopePath: string) {
  if (scopePath === '') return true
  if (scopePath === '.') return directory === ''
  return directory === scopePath || directory.startsWith(`${scopePath}/`)
}

export function targetForDirectory(directory: string) {
  return directory || '.'
}

export function normalizeTarget(value: string) {
  const normalized = value.trim().replace(/^\/+|\/+$/g, '')
  if (!normalized || normalized === '.') return '.'
  if (normalized.includes('..') || normalized.includes('\\')) throw new Error(`invalid target directory: ${value}`)
  return normalized
}

export function collapseTargets(targets: string[]) {
  const unique = [...new Set(targets)]
  if (unique.includes('')) return ['']
  return unique
    .sort((left, right) => left.length - right.length || left.localeCompare(right))
    .filter((candidate, index, all) => !all.slice(0, index).some((parent) => (
      parent !== '.' && candidate !== '.' && candidate.startsWith(`${parent}/`)
    )))
}

export function stateFingerprint(photos: GeneratorPhotoState[]) {
  const hash = createHash('sha256')
  for (const photo of [...photos].sort((left, right) => left.sourcePath.localeCompare(right.sourcePath))) {
    hash.update(photo.sourcePath)
    hash.update('\0')
    hash.update(photo.sourceFingerprint)
    hash.update('\0')
  }
  return hash.digest('hex')
}

export function photoStateMap(photos: DiscoveredPhoto[]) {
  return new Map(photos.map((photo) => [photo.sourceRelativePath, photoState(photo)]))
}

export function photoState(photo: DiscoveredPhoto): GeneratorPhotoState {
  return {
    id: photo.id,
    sourcePath: photo.sourceRelativePath,
    sourceFingerprint: photo.sourceFingerprint,
    originalKey: photo.originalKey,
    thumbnailKey: photo.thumbnailKey,
    width: photo.width,
    height: photo.height,
    contentType: photo.contentType,
    size: photo.size,
    thumbnailVersion: photo.thumbnailVersion,
    originalUploaded: true,
    thumbnailUploaded: true,
    fileSize: photo.size,
    modifiedAtMs: photo.modifiedAtMs,
    createdAtMs: photo.createdAtMs,
    metadataSignature: photo.metadataSignature,
  }
}

export function configFromEnvironment(environment: NodeJS.ProcessEnv = process.env): GeneratorConfig {
  const imageDirectory = environment.IMAGE_DIRECTORY?.trim()
  const sitePassword = environment.SITE_PASSWORD?.trim()
  if (!imageDirectory) throw new Error('IMAGE_DIRECTORY is required')
  if (!sitePassword) throw new Error('SITE_PASSWORD is required')
  return {
    imageDirectory,
    stateDirectory: environment.GENERATOR_STATE_DIRECTORY?.trim() || '/state',
    excludedDirectories: parseExcludedDirectories(environment.GENERATOR_EXCLUDED_DIRECTORIES),
    backendURL: environment.GENERATOR_BACKEND_URL?.trim() || 'http://backend:4000',
    sitePassword,
    thumbnailVersion: environment.THUMBNAIL_VERSION?.trim() || 'sharp-webp-v1',
    debounceMilliseconds: Number(environment.GENERATOR_DEBOUNCE_MS || 2000),
    logLevel: parseLogLevel(environment.GENERATOR_LOG_LEVEL),
  }
}
