import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import sharp from 'sharp'
import { BackendClient } from './backend-client.js'
import { discoverImages, fingerprintLibrary, relativePath, scanPhoto, sidecarCandidates, sourceFingerprint } from './scanner.js'
import { emptyState, loadState, saveState } from './state.js'
import type {
  CatalogPhoto,
  DiscoveredPhoto,
  GenerationAlbumPayload,
  GeneratorConfig,
  GeneratorPhotoState,
  GeneratorState,
} from './types.js'

function statePath(config: GeneratorConfig) {
  return join(config.stateDirectory, 'generator-state.json')
}

function catalogState(photo: CatalogPhoto, fingerprint: string, sourcePath: string): GeneratorPhotoState {
  return {
    id: photo.photoId || `catalog-${photo.key}`,
    sourcePath,
    sourceFingerprint: fingerprint,
    originalKey: photo.originalKey || photo.key,
    thumbnailKey: photo.thumbnailKey || '',
    width: photo.width || 1,
    height: photo.height || 1,
    contentType: 'image/jpeg',
    size: 0,
    thumbnailVersion: photo.thumbnailVersion || '',
    originalUploaded: true,
    thumbnailUploaded: Boolean(photo.thumbnailKey),
  }
}

function sameFingerprint(value: GeneratorPhotoState | undefined, fingerprint: string) {
  return value?.sourceFingerprint === fingerprint
}

function metadataArrays(metadata: Record<string, string | string[]>): Record<string, string[]> {
  return Object.fromEntries(Object.entries(metadata).map(([key, value]) => [key, Array.isArray(value) ? value : [value]]))
}

function photoPayload(photo: DiscoveredPhoto) {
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
    featured: photo.featured,
    tags: photo.tags,
    albums: photo.albums,
    metadata: metadataArrays(photo.metadata),
  }
}

function albumPayload(photoList: DiscoveredPhoto[], path: string): GenerationAlbumPayload {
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

export class PhotoGenerator {
  private readonly client: BackendClient
  private readonly stateFile: string

  constructor(private readonly config: GeneratorConfig) {
    this.client = new BackendClient(config)
    this.stateFile = statePath(config)
  }

  async reconcile(): Promise<{ changed: boolean; photos: number; generationID?: string }> {
    if (!existsSync(this.config.imageDirectory)) {
      throw new Error(`Image directory does not exist: ${this.config.imageDirectory}`)
    }
    await mkdir(this.config.stateDirectory, { recursive: true })
    const state = await loadState(this.stateFile)
    const imagePaths = await discoverImages(this.config.imageDirectory)
    const catalog = await this.client.catalog()
    const catalogBySource = new Map(catalog.filter((photo) => photo.sourcePath).map((photo) => [photo.sourcePath!, photo]))
    const catalogByFingerprint = new Map(catalog.filter((photo) => photo.fingerprint).map((photo) => [photo.fingerprint!, photo]))
    const currentSourcePaths = new Set(imagePaths.map((path) => relativePath(this.config.imageDirectory, path)))
    // A published library gets a fresh namespace for changed objects. A
    // failed/unpublished generation keeps its namespace so the staged work
    // can be resumed without creating duplicate objects.
    const scanGenerationID = state.published ? randomUUID() : (state.generationId || randomUUID())

    const libraryPhotos = await Promise.all(imagePaths.map(async (sourcePath) => {
      const sourceRelativePath = relativePath(this.config.imageDirectory, sourcePath)
      const sidecarState = state.photos[sourceRelativePath]
      const currentFingerprint = await this.fingerprintOnly(sourcePath)
      const sourceCatalog = catalogBySource.get(sourceRelativePath)
      const fingerprintCatalog = catalogByFingerprint.get(currentFingerprint)
      const prior = sidecarState || (sourceCatalog ? catalogState(sourceCatalog, sourceCatalog.fingerprint || currentFingerprint, sourceRelativePath) : undefined)
      const fingerprintAsset = state.assets[currentFingerprint] || (
        fingerprintCatalog?.sourcePath && !currentSourcePaths.has(fingerprintCatalog.sourcePath)
          ? catalogState(fingerprintCatalog, currentFingerprint, fingerprintCatalog.sourcePath)
          : undefined
      )
      // Prefer the exact source-path record when duplicate files share a
      // fingerprint. Fingerprint-only matching is reserved for moves, where
      // no current path record exists.
      const asset = (sameFingerprint(sidecarState, currentFingerprint) ? sidecarState : undefined) || (sourceCatalog
        ? undefined
        : fingerprintAsset && (!fingerprintAsset.sourcePath || !currentSourcePaths.has(fingerprintAsset.sourcePath))
          ? fingerprintAsset
          : undefined)
      const photo = await scanPhoto(
        this.config.imageDirectory,
        sourcePath,
        prior,
        asset,
        scanGenerationID,
        this.config.thumbnailVersion,
      )
      const reusable = sameFingerprint(sidecarState, photo.sourceFingerprint) || Boolean(asset)
      photo.needsOriginalUpload = !reusable && (!sourceCatalog || Boolean(sourceCatalog.fingerprint && sourceCatalog.fingerprint !== photo.sourceFingerprint))
      const reusableThumbnail = Boolean(photo.thumbnailKey) && (
        (sameFingerprint(sidecarState, photo.sourceFingerprint) && sidecarState?.thumbnailKey === photo.thumbnailKey && sidecarState.thumbnailVersion === this.config.thumbnailVersion) ||
        (Boolean(asset) && asset?.thumbnailKey === photo.thumbnailKey && asset.thumbnailVersion === this.config.thumbnailVersion)
      )
      photo.needsThumbnail = !reusableThumbnail
      if (sourceCatalog && !sourceCatalog.fingerprint && sourceCatalog.thumbnailKey) {
        photo.needsOriginalUpload = false
        photo.needsThumbnail = false
      }
      return photo
    }))

    const fingerprint = fingerprintLibrary(libraryPhotos)
    const thumbnailVersionsMatch = libraryPhotos.every((photo) => (
      state.photos[photo.sourceRelativePath]?.thumbnailVersion === this.config.thumbnailVersion
    ))
    if (state.published && state.libraryFingerprint === fingerprint && thumbnailVersionsMatch) {
      return { changed: false, photos: libraryPhotos.length }
    }

    const generationID = scanGenerationID
    state.generationId = generationID
    state.generationFingerprint = fingerprint
    state.published = false
    state.lastError = undefined
    await saveState(this.stateFile, state)

    try {
      await this.client.beginGeneration(generationID, fingerprint, libraryPhotos.length)
      for (const photo of libraryPhotos) {
        await this.reconcileMedia(photo, state)
        await this.client.stagePhoto(generationID, photo.id, photoPayload(photo))
        state.photos[photo.sourceRelativePath] = this.photoState(photo)
        await saveState(this.stateFile, state)
      }

      const albumPaths = new Set(libraryPhotos.flatMap((photo) => photo.albums))
      for (const path of [...albumPaths].sort()) {
        await this.client.stageAlbum(generationID, path, albumPayload(libraryPhotos, path))
      }

      const featuredSelectors = libraryPhotos.filter((photo) => photo.featured).map((photo) => photo.id)
      await this.client.publish(generationID, featuredSelectors)
      await this.removeStaleObjects(catalog, libraryPhotos)

      state.photos = Object.fromEntries(libraryPhotos.map((photo) => [photo.sourceRelativePath, this.photoState(photo)]))
      state.assets = Object.fromEntries(libraryPhotos.map((photo) => [photo.sourceFingerprint, this.photoState(photo)]))
      state.libraryFingerprint = fingerprint
      state.published = true
      state.lastError = undefined
      await saveState(this.stateFile, state)
      return { changed: true, photos: libraryPhotos.length, generationID }
    } catch (error) {
      state.published = false
      state.lastError = String(error)
      await saveState(this.stateFile, state)
      await this.client.fail(generationID, error)
      throw error
    }
  }

  private async fingerprintOnly(sourcePath: string) {
    // scanPhoto performs the authoritative validation and includes sidecar
    // data. This lightweight pass lets us match a moved file to the catalog
    // before choosing its stable object keys.
    let sidecar: Record<string, unknown> = {}
    for (const candidate of sidecarCandidates(sourcePath)) {
      if (!existsSync(candidate)) continue
      sidecar = JSON.parse(await readFile(candidate, 'utf8')) as Record<string, unknown>
      break
    }
    return sourceFingerprint(sourcePath, sidecar)
  }

  private async reconcileMedia(photo: DiscoveredPhoto, state: GeneratorState) {
    const previous = state.photos[photo.sourceRelativePath]
    if (photo.needsOriginalUpload) {
      if (!(await this.client.headOriginal(photo.originalKey))) {
        await this.client.uploadOriginal(photo.originalKey, await readFile(photo.sourcePath), photo.contentType)
      }
    } else if (!(previous?.originalUploaded ?? false) && !(await this.client.headOriginal(photo.originalKey))) {
      await this.client.uploadOriginal(photo.originalKey, await readFile(photo.sourcePath), photo.contentType)
    }

    const thumbnailKnown = previous?.thumbnailUploaded && previous.thumbnailKey === photo.thumbnailKey && previous.thumbnailVersion === photo.thumbnailVersion
    if (photo.needsThumbnail || !thumbnailKnown) {
      if (await this.client.headThumbnail(photo.thumbnailKey)) return
      const thumbnail = await sharp(photo.sourcePath).rotate().resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true }).webp({ quality: 86 }).toBuffer()
      await this.client.uploadThumbnail(photo.thumbnailKey, thumbnail)
    }
  }

  private photoState(photo: DiscoveredPhoto): GeneratorPhotoState {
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
    }
  }

  private async removeStaleObjects(catalog: CatalogPhoto[], current: DiscoveredPhoto[]) {
    const originalKeys = new Set(current.map((photo) => photo.originalKey))
    const thumbnailKeys = new Set(current.map((photo) => photo.thumbnailKey))
    for (const photo of catalog) {
      const originalKey = photo.originalKey || photo.key
      if (originalKey && !originalKeys.has(originalKey)) await this.client.deleteOriginal(originalKey)
      if (photo.thumbnailKey && !thumbnailKeys.has(photo.thumbnailKey)) await this.client.deleteThumbnail(photo.thumbnailKey)
    }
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
    backendURL: environment.GENERATOR_BACKEND_URL?.trim() || 'http://backend:4000',
    sitePassword,
    thumbnailVersion: environment.THUMBNAIL_VERSION?.trim() || 'sharp-webp-v1',
    debounceMilliseconds: Number(environment.GENERATOR_DEBOUNCE_MS || 2000),
  }
}
