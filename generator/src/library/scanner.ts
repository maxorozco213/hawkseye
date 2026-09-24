import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { basename, dirname, extname, join, relative, sep } from 'node:path'
import sharp from 'sharp'
import { extractPhotoMetadata, metadataExtractionVersion } from './exif.js'
import type {
  AlbumRef,
  DiscoveredPhoto,
  GeneratorPhotoState,
  PhotoSidecar,
} from '../shared/types.js'

export interface DirectorySnapshot {
  files: Record<string, string>
  images: string[]
}

export const supportedExtensions = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.avif',
  '.gif',
])

const knownSidecarFields = new Set([
  'title',
  'alt',
  'date',
  'location',
  'type',
  'tags',
  'albums',
  // Deprecated selection metadata is intentionally ignored. Featured photos
  // are configured in featured.json instead.
  'featured',
  'metadata',
])

export async function discoverImages(
  directory: string,
  root = directory,
  ignoredDirectories: ReadonlySet<string> = new Set(),
): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true })
  const images: string[] = []
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue
    const fullPath = join(directory, entry.name)
    if (entry.isDirectory()) {
      if (ignoredDirectories.has(relativePath(root, fullPath))) continue
      images.push(...(await discoverImages(fullPath, root, ignoredDirectories)))
    }
    if (
      entry.isFile() &&
      supportedExtensions.has(extname(entry.name).toLowerCase())
    ) {
      images.push(fullPath)
    }
  }
  return images.sort((left, right) => left.localeCompare(right))
}

export async function snapshotDirectories(
  root: string,
  ignoredDirectories: ReadonlySet<string> = new Set(),
): Promise<Map<string, DirectorySnapshot>> {
  return snapshotDirectory(root, '', true, ignoredDirectories)
}

export async function snapshotDirectory(
  root: string,
  directory: string,
  recursive: boolean,
  ignoredDirectories: ReadonlySet<string> = new Set(),
): Promise<Map<string, DirectorySnapshot>> {
  const snapshots = new Map<string, DirectorySnapshot>()
  const start = directory ? join(root, directory) : root

  async function visit(directory: string) {
    const entries = await readdir(directory, { withFileTypes: true })
    const files: Record<string, string> = {}
    const images: string[] = []
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      const fullPath = join(directory, entry.name)
      if (entry.isDirectory()) {
        const childRelativePath = relativePath(root, fullPath)
        if (ignoredDirectories.has(childRelativePath)) continue
        if (recursive) await visit(fullPath)
        continue
      }
      if (!entry.isFile()) continue
      const details = await stat(fullPath)
      // This is deliberately metadata-only. The generator uses this record
      // to decide whether Sharp needs to open the file at all.
      files[entry.name] = [
        details.size,
        details.mtimeMs,
        details.birthtimeMs,
        details.mode,
      ].join(':')
      if (supportedExtensions.has(extname(entry.name).toLowerCase())) images.push(fullPath)
    }
    snapshots.set(relativePath(root, directory) === '.' ? '' : relativePath(root, directory), {
      files,
      images: images.sort((left, right) => left.localeCompare(right)),
    })
  }

  await visit(start)
  return snapshots
}

export function directorySignature(files: Record<string, string>): string {
  const hash = createHash('sha256')
  for (const [name, signature] of Object.entries(files).sort(([left], [right]) => left.localeCompare(right))) {
    hash.update(name)
    hash.update('\0')
    hash.update(signature)
    hash.update('\0')
  }
  return hash.digest('hex')
}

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

export async function readSidecar(root: string, sourcePath: string): Promise<PhotoSidecar> {
  for (const candidate of sidecarCandidates(sourcePath)) {
    if (candidate === join(root, 'featured.json')) continue
    if (!existsSync(candidate)) continue
    try {
      return JSON.parse(await readFile(candidate, 'utf8')) as PhotoSidecar
    } catch (error) {
      throw new Error(`Invalid photo metadata ${candidate}: ${String(error)}`)
    }
  }
  return {}
}

async function sidecarSignature(root: string, sourcePath: string): Promise<string> {
  const hash = createHash('sha256')
  for (const candidate of sidecarCandidates(sourcePath)) {
    if (candidate === join(root, 'featured.json') || !existsSync(candidate)) continue
    hash.update(relativePath(root, candidate))
    hash.update('\0')
    hash.update(await readFile(candidate))
    hash.update('\0')
  }
  return hash.digest('hex')
}

export async function sourceMetadataSignature(root: string, sourcePath: string): Promise<string> {
  const details = await stat(sourcePath)
  const hash = createHash('sha256')
  hash.update(JSON.stringify({
    size: details.size,
    modifiedAtMs: details.mtimeMs,
    createdAtMs: details.birthtimeMs,
    sidecar: await sidecarSignature(root, sourcePath),
  }))
  return hash.digest('hex')
}

export function cleanList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return [...new Set(value.filter((entry): entry is string => typeof entry === 'string').map((entry) => entry.trim()).filter(Boolean))]
}

function slugify(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'untitled'
}

function titleFromName(value: string): string {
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

function contentType(format: string): string {
  if (format === 'jpeg') return 'image/jpeg'
  if (format === 'png') return 'image/png'
  if (format === 'webp') return 'image/webp'
  if (format === 'avif') return 'image/avif'
  if (format === 'gif') return 'image/gif'
  return format === 'heif' ? 'image/avif' : `image/${format}`
}

function extensionMatchesFormat(extension: string, format: string): boolean {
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

function fingerprintSidecar(sidecar: PhotoSidecar): PhotoSidecar {
  const { featured: _featured, ...metadata } = sidecar as PhotoSidecar & { featured?: unknown }
  return metadata
}

function albumRefs(root: string, sourcePath: string, sidecar: PhotoSidecar): AlbumRef[] {
  const relative = relativePath(root, sourcePath)
  const directoryParts = relative.split('/').slice(0, -1)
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

export async function sourceFingerprint(sourcePath: string, sidecar: PhotoSidecar): Promise<string> {
  const hash = createHash('sha256')
  hash.update(await readFile(sourcePath))
  hash.update('\0')
  hash.update(JSON.stringify(fingerprintSidecar(sidecar)))
  return hash.digest('hex')
}

export async function scanPhoto(
  root: string,
  sourcePath: string,
  prior?: GeneratorPhotoState,
  asset?: GeneratorPhotoState,
  generationID = '',
  thumbnailVersion = 'sharp-webp-v1',
  assetCandidates?: ReadonlyMap<string, GeneratorPhotoState>,
): Promise<DiscoveredPhoto> {
  const sourceRelativePath = relativePath(root, sourcePath)
  const sidecar = await readSidecar(root, sourcePath)
  const image = sharp(sourcePath)
  const details = await stat(sourcePath)
  const metadataSignature = await sourceMetadataSignature(root, sourcePath)
  const metadata = await image.metadata()
  const extracted = await extractPhotoMetadata(metadata.exif)
  const format = metadata.format ?? ''
  const extension = extname(sourcePath).toLowerCase()
  if (!format || !extensionMatchesFormat(extension, format)) {
    throw new Error(`Image format does not match extension: ${sourcePath}`)
  }
  if (!metadata.width || !metadata.height) throw new Error(`Image has no dimensions: ${sourcePath}`)
  const fingerprint = await sourceFingerprint(sourcePath, sidecar)
  const fingerprintAsset = asset ?? assetCandidates?.get(fingerprint)
  const stableAsset = fingerprintAsset && fingerprintAsset.sourceFingerprint === fingerprint ? fingerprintAsset : undefined
  const stablePrior = prior && prior.sourceFingerprint === fingerprint ? prior : undefined
  const reusableAssetThumbnail = stableAsset && stableAsset.thumbnailVersion === thumbnailVersion && stableAsset.thumbnailKey
    ? stableAsset
    : undefined
  const reusablePriorThumbnail = stablePrior && stablePrior.thumbnailVersion === thumbnailVersion && stablePrior.thumbnailKey
    ? stablePrior
    : undefined
  const id = stableAsset?.id ?? stablePrior?.id ?? photoID(sourceRelativePath)
  const changed = !stableAsset && !stablePrior
  const originalKey = stableAsset?.originalKey ?? stablePrior?.originalKey ?? (
    changed && prior && generationID
      ? `library/_generations/${generationID}/${sourceRelativePath}`
      : `library/${sourceRelativePath}`
  )
  const thumbnailKey = reusableAssetThumbnail?.thumbnailKey ?? reusablePriorThumbnail?.thumbnailKey ?? (
    changed && (prior || generationID)
      ? `thumbnails/${generationID || 'initial'}/${id}.webp`
      : `thumbnails/${thumbnailVersion}/${id}.webp`
  )
  const refs = albumRefs(root, sourcePath, sidecar)
  return {
    id,
    sourcePath,
    sourceRelativePath,
    sourceFingerprint: fingerprint,
    title: sidecar.title?.trim() || titleFromName(basename(sourcePath)),
    alt: sidecar.alt?.trim() || sidecar.title?.trim() || titleFromName(basename(sourcePath)),
    date: sidecar.date?.trim() || extracted.date,
    location: sidecar.location?.trim() || undefined,
    type: sidecar.type?.trim() || undefined,
    tags: cleanList(sidecar.tags),
    albums: refs.map((entry) => entry.path),
    albumRefs: refs,
    metadata: { ...extracted.metadata, ...metadataValues(sidecar),
      ...(sidecar.date?.trim() ? { captureDateSource: ['sidecar'], captureTimezone: ['sidecar'] } : {}),
      metadataExtractionVersion: [metadataExtractionVersion] },
    contentType: contentType(format),
    size: details.size,
    modifiedAtMs: details.mtimeMs,
    createdAtMs: details.birthtimeMs,
    metadataSignature,
    width: metadata.width,
    height: metadata.height,
    format,
    originalKey,
    thumbnailKey,
    thumbnailVersion,
    needsOriginalUpload: !stableAsset && !stablePrior,
    needsThumbnail: !stableAsset && !stablePrior,
  }
}

export function fingerprintLibrary(photos: DiscoveredPhoto[]): string {
  const hash = createHash('sha256')
  for (const photo of [...photos].sort((left, right) => left.sourceRelativePath.localeCompare(right.sourceRelativePath))) {
    hash.update(photo.sourceRelativePath)
    hash.update('\0')
    hash.update(photo.sourceFingerprint)
  }
  return hash.digest('hex')
}
