import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, stat } from 'node:fs/promises'
import { join, relative as pathRelative, sep } from 'node:path'
import sharp from 'sharp'
import { BackendClient, type PublishSettings } from './backend-client.js'
import { readFeaturedConfig, selectKnownFeaturedPaths } from '../library/featured.js'
import { parseExcludedDirectories, pathIsExcluded } from '../library/exclusions.js'
import { createLogger, errorFields, parseLogLevel, type GeneratorLogger } from '../shared/logger.js'
import {
  directoryPath,
  directorySignature,
  fingerprintLibrary,
  relativePath,
  scanPhoto,
  sourceMetadataSignature,
  snapshotDirectory,
  snapshotDirectories,
  type DirectorySnapshot,
} from '../library/scanner.js'
import { emptyState, loadState, saveState } from './state.js'
import {
  manifestEntries,
  mergeProductionManifest,
  requireManifestRevision,
  saveProductionManifest,
  type ProductionManifest,
  type ProductionManifestEntry,
} from './production-manifest.js'
import type {
  CatalogPhoto,
  DiscoveredPhoto,
  GenerationAlbumPayload,
  GeneratorConfig,
  GeneratorDirectoryState,
  GeneratorPhotoState,
  GeneratorState,
} from '../shared/types.js'

interface ScopePlan {
  scopePath: string
  generationID: string
  fingerprint: string
  snapshots: Map<string, DirectorySnapshot>
  catalog: CatalogPhoto[]
  photos: DiscoveredPhoto[]
}

export type DeltaPublishMode = 'append' | 'full'

export interface DeltaPublishResult {
  changed: boolean
  newPhotos: string[]
  changedPhotos: string[]
  removedPhotos: string[]
  revision: number
  generationID?: string
  uploadedPhotos: string[]
}

interface DeltaPlan {
  mode: DeltaPublishMode
  manifest: ProductionManifest
  state: GeneratorState
  snapshots: Map<string, DirectorySnapshot>
  photos: DiscoveredPhoto[]
  removedPaths: string[]
  previousRecords: Array<CatalogPhoto | GeneratorPhotoState>
  settings: PublishSettings
  generationID: string
  revision: number
}

const maxConcurrentPhotoScans = 8

async function mapWithConcurrency<T, R>(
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
    size: photo.size || 0,
    thumbnailVersion: photo.thumbnailVersion || '',
    originalUploaded: true,
    thumbnailUploaded: Boolean(photo.thumbnailKey),
    fileSize: photo.size || 0,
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

function sourceInScope(sourcePath: string, scopePath: string) {
  if (scopePath === '') return true
  if (scopePath === '.') return !sourcePath.includes('/')
  return sourcePath === scopePath || sourcePath.startsWith(`${scopePath}/`)
}

function directoryInScope(directory: string, scopePath: string) {
  if (scopePath === '') return true
  if (scopePath === '.') return directory === ''
  return directory === scopePath || directory.startsWith(`${scopePath}/`)
}

function targetForDirectory(directory: string) {
  return directory || '.'
}

function normalizeTarget(value: string) {
  const normalized = value.trim().replace(/^\/+|\/+$/g, '')
  if (!normalized || normalized === '.') return '.'
  if (normalized.includes('..') || normalized.includes('\\')) throw new Error(`invalid target directory: ${value}`)
  return normalized
}

function collapseTargets(targets: string[]) {
  const unique = [...new Set(targets)]
  if (unique.includes('')) return ['']
  return unique
    .sort((left, right) => left.length - right.length || left.localeCompare(right))
    .filter((candidate, index, all) => !all.slice(0, index).some((parent) => (
      parent !== '.' && candidate !== '.' && candidate.startsWith(`${parent}/`)
    )))
}

function stateFingerprint(photos: GeneratorPhotoState[]) {
  const hash = createHash('sha256')
  for (const photo of [...photos].sort((left, right) => left.sourcePath.localeCompare(right.sourcePath))) {
    hash.update(photo.sourcePath)
    hash.update('\0')
    hash.update(photo.sourceFingerprint)
    hash.update('\0')
  }
  return hash.digest('hex')
}

function photoStateMap(photos: DiscoveredPhoto[]) {
  return new Map(photos.map((photo) => [photo.sourceRelativePath, photoState(photo)]))
}

function photoState(photo: DiscoveredPhoto): GeneratorPhotoState {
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

export class PhotoGenerator {
  private readonly client: BackendClient
  private readonly stateFile: string
  private readonly ignoredDirectories: ReadonlySet<string>
  private readonly excludedDirectories: ReadonlySet<string>
  private readonly logger: GeneratorLogger

  constructor(private readonly config: GeneratorConfig, client?: BackendClient) {
    this.logger = createLogger(config.logLevel ?? 'info')
    this.client = client ?? new BackendClient(config)
    this.stateFile = statePath(config)
    this.excludedDirectories = new Set(config.excludedDirectories ?? [])
    const stateRelativePath = pathRelative(config.imageDirectory, config.stateDirectory).split(sep).join('/')
    const ignoredDirectories = new Set(this.excludedDirectories)
    if (stateRelativePath && stateRelativePath !== '.' && !stateRelativePath.startsWith('../') && stateRelativePath !== '..') {
      ignoredDirectories.add(stateRelativePath)
    }
    this.ignoredDirectories = ignoredDirectories
  }

  async reconcile(
    targetDirectories?: string[],
    preservedSettings?: PublishSettings,
  ): Promise<{ changed: boolean; photos: number; generationID?: string; uploadedPhotos: string[] }> {
    return this.client.withPublicationLease(
      () => this.reconcileWithPublicationLease(targetDirectories, preservedSettings),
      (error) => this.logger.error('publication-lease-release-failed', errorFields(error)),
    )
  }

  async reconcileDelta(
    targetDirectories: string[],
    mode: DeltaPublishMode,
    manifest: ProductionManifest,
    preservedSettings?: PublishSettings,
  ): Promise<DeltaPublishResult> {
    const plan = await this.buildDeltaPlan(targetDirectories, mode, manifest, preservedSettings)
    if (!plan) {
      return {
        changed: false,
        newPhotos: [],
        changedPhotos: [],
        removedPhotos: [],
        revision: requireManifestRevision(manifest),
        uploadedPhotos: [],
      }
    }
    return this.client.withPublicationLease(
      () => this.publishDeltaPlan(plan),
      (error) => this.logger.error('publication-lease-release-failed', errorFields(error)),
    )
  }

  private async buildDeltaPlan(
    targetDirectories: string[],
    mode: DeltaPublishMode,
    manifest: ProductionManifest,
    preservedSettings?: PublishSettings,
  ): Promise<DeltaPlan | undefined> {
    if (!existsSync(this.config.imageDirectory)) {
      throw new Error(`Image directory does not exist: ${this.config.imageDirectory}`)
    }
    const revision = requireManifestRevision(manifest)
    const normalizedTargets = collapseTargets(targetDirectories.map(normalizeTarget))
    const snapshots = await snapshotDirectories(this.config.imageDirectory, this.ignoredDirectories)
    for (const target of normalizedTargets) {
      const targetDirectory = target === '.' ? this.config.imageDirectory : join(this.config.imageDirectory, target)
      const details = await stat(targetDirectory).catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
        throw error
      })
      if (!details?.isDirectory()) throw new Error(`target is not a directory: ${target}`)
    }

    const imagePaths = [...snapshots.values()]
      .flatMap((snapshot) => snapshot.images)
      .filter((sourcePath) => {
        const sourceRelativePath = relativePath(this.config.imageDirectory, sourcePath)
        return normalizedTargets.some((target) => sourceInScope(sourceRelativePath, target))
      })
      .sort((left, right) => left.localeCompare(right))
    const localSourcePaths = new Set(imagePaths.map((path) => relativePath(this.config.imageDirectory, path)))
    const entries = manifestEntries(manifest)
    const entriesByPath = new Map(entries.map((entry) => [entry.sourcePath, entry]))
    const state = await loadState(this.stateFile)
    const currentSourcePaths = new Set(Object.keys(state.photos))
    for (const sourcePath of localSourcePaths) currentSourcePaths.add(sourcePath)
    const assetCandidates = new Map<string, GeneratorPhotoState>()
    for (const candidate of Object.values(state.assets)) {
      if (candidate.sourceFingerprint && !currentSourcePaths.has(candidate.sourcePath)) assetCandidates.set(candidate.sourceFingerprint, candidate)
    }

    const candidatePaths: string[] = []
    for (const sourcePath of imagePaths) {
      const sourceRelativePath = relativePath(this.config.imageDirectory, sourcePath)
      const entry = entriesByPath.get(sourceRelativePath)
      if (mode === 'append') {
        if (!entry) candidatePaths.push(sourcePath)
        continue
      }
      const prior = state.photos[sourceRelativePath]
      const metadataSignature = await sourceMetadataSignature(this.config.imageDirectory, sourcePath)
      const unchanged = Boolean(
        entry
        && prior
        && prior.metadataSignature
        && prior.metadataSignature === metadataSignature
        && prior.sourceFingerprint === entry.fingerprint
        && prior.originalKey === entry.originalKey
        && prior.thumbnailKey === entry.thumbnailKey
        && prior.thumbnailVersion === entry.thumbnailVersion
        && entry.fingerprint,
      )
      if (!unchanged) candidatePaths.push(sourcePath)
    }

    const generationID = randomUUID()
    const photos = await mapWithConcurrency(candidatePaths, maxConcurrentPhotoScans, async (sourcePath) => {
      const sourceRelativePath = relativePath(this.config.imageDirectory, sourcePath)
      const entry = entriesByPath.get(sourceRelativePath)
      const prior = state.photos[sourceRelativePath] || (entry ? catalogState({
        key: entry.originalKey || `library/${entry.sourcePath}`,
        sourcePath: entry.sourcePath,
        originalKey: entry.originalKey,
        thumbnailKey: entry.thumbnailKey,
        fingerprint: entry.fingerprint,
        thumbnailVersion: entry.thumbnailVersion,
      }, entry.fingerprint, sourceRelativePath) : undefined)
      const photo = await scanPhoto(
        this.config.imageDirectory,
        sourcePath,
        prior,
        undefined,
        generationID,
        this.config.thumbnailVersion,
        assetCandidates,
      )
      photo.needsOriginalUpload = !entry || !entry.fingerprint || photo.sourceFingerprint !== entry.fingerprint
      photo.needsThumbnail = !entry || !entry.thumbnailKey || !entry.fingerprint
        || photo.sourceFingerprint !== entry.fingerprint
        || entry.thumbnailVersion !== this.config.thumbnailVersion
      return photo
    })
    const removedPaths = mode === 'full'
      ? [...new Set(entries.map((entry) => entry.sourcePath).filter((sourcePath) => !localSourcePaths.has(sourcePath)))]
      : []
    if (photos.length === 0 && removedPaths.length === 0) return undefined

    const previousRecords: Array<CatalogPhoto | GeneratorPhotoState> = []
    for (const sourcePath of [...removedPaths, ...photos.filter((photo) => entriesByPath.has(photo.sourceRelativePath)).map((photo) => photo.sourceRelativePath)]) {
      const entry = entriesByPath.get(sourcePath)
      if (entry) previousRecords.push({
        key: entry.originalKey || `library/${entry.sourcePath}`,
        sourcePath: entry.sourcePath,
        originalKey: entry.originalKey,
        thumbnailKey: entry.thumbnailKey,
        fingerprint: entry.fingerprint,
        thumbnailVersion: entry.thumbnailVersion,
      })
    }
    return {
      mode,
      manifest,
      state,
      snapshots,
      photos,
      removedPaths,
      previousRecords,
      settings: preservedSettings ?? {
        title: 'Featured',
        subtitle: 'A little bit of this, a little bit of that.',
        photos: [],
      },
      generationID,
      revision,
    }
  }

  private async publishDeltaPlan(plan: DeltaPlan): Promise<DeltaPublishResult> {
    const uploadedPhotos: string[] = []
    let committed = false
    let started = false
    try {
      const generationMode = plan.mode === 'append' ? 'append' : 'delta'
      await this.client.beginGeneration(
        plan.generationID,
        fingerprintLibrary(plan.photos),
        plan.photos.length,
        '',
        {
          mode: generationMode,
          expectedCatalogRevision: plan.revision,
          expectedDeletions: plan.removedPaths.length,
        },
      )
      started = true
      for (const photo of plan.photos) {
        if (await this.reconcileMedia(photo, plan.state)) uploadedPhotos.push(photo.sourceRelativePath)
        await this.client.stagePhoto(plan.generationID, photo.id, photoPayload(photo))
      }
      const albumPaths = new Set(plan.photos.flatMap((photo) => photo.albums))
      for (const path of [...albumPaths].sort()) {
        await this.client.stageAlbum(plan.generationID, path, albumPayload(plan.photos, path))
      }
      for (const sourcePath of plan.removedPaths) await this.client.stageDeletion(plan.generationID, sourcePath)
      const published = await this.client.publishWithSettings(plan.generationID, plan.settings)
      committed = true
      let nextState: GeneratorState | undefined
      try {
        if (published.revision !== plan.revision + 1) {
          throw new Error(
            `backend returned unexpected catalog revision ${published.revision}; expected ${plan.revision + 1}`,
          )
        }
        const upserts: ProductionManifestEntry[] = plan.photos.map((photo) => ({
          sourcePath: photo.sourceRelativePath,
          originalKey: photo.originalKey,
          thumbnailKey: photo.thumbnailKey,
          fingerprint: photo.sourceFingerprint,
          thumbnailVersion: photo.thumbnailVersion,
        }))
        nextState = structuredClone(plan.state)
        for (const sourcePath of plan.removedPaths) delete nextState.photos[sourcePath]
        for (const photo of plan.photos) nextState.photos[photo.sourceRelativePath] = photoState(photo)
        nextState.assets = { ...nextState.assets }
        for (const photo of plan.photos) {
          const statePhoto = photoState(photo)
          if (statePhoto.sourceFingerprint) nextState.assets[statePhoto.sourceFingerprint] = statePhoto
        }
        nextState.libraryFingerprint = stateFingerprint(Object.values(nextState.photos))
        nextState.generationId = plan.generationID
        nextState.generationFingerprint = fingerprintLibrary(plan.photos)
        nextState.published = true
        nextState.manifestReady = true
        nextState.lastError = undefined
        for (const directory of Object.keys(nextState.directories)) {
          if (!plan.snapshots.has(directory)) delete nextState.directories[directory]
        }
        for (const [directory, snapshot] of plan.snapshots) {
          const photos = Object.fromEntries(Object.entries(nextState.photos).filter(([sourcePath]) => directoryPath(sourcePath) === directory))
          nextState.directories[directory] = {
            path: directory,
            signature: directorySignature(snapshot.files),
            files: snapshot.files,
            sourceFingerprint: stateFingerprint(Object.values(photos)),
            photos,
            generationId: plan.generationID,
            status: 'published',
          }
        }
        await mergeProductionManifest(
          this.config.stateDirectory,
          plan.manifest,
          upserts,
          plan.removedPaths,
          published.revision,
        )
        await saveState(this.stateFile, nextState)
      } catch (error) {
        try {
          await saveProductionManifest(this.config.stateDirectory, plan.manifest)
        } catch (restoreError) {
          error = new Error(
            `${error instanceof Error ? error.message : String(error)}; restoring the prior local manifest also failed: ${restoreError instanceof Error ? restoreError.message : String(restoreError)}`,
            { cause: error },
          )
        }
        const detail = error instanceof Error ? error.message : String(error)
        throw new Error(
          `production publication committed at catalog revision ${published.revision}, but local state/manifest update failed; run --sync-manifest: ${detail}`,
          { cause: error },
        )
      }
      try {
        await this.removeStaleObjects(plan.previousRecords, Object.values(nextState?.photos ?? {}))
      } catch (error) {
        this.logger.error('stale-object-cleanup-failed', errorFields(error))
      }
      return {
        changed: true,
        newPhotos: plan.photos.filter((photo) => !manifestEntries(plan.manifest).some((entry) => entry.sourcePath === photo.sourceRelativePath)).map((photo) => photo.sourceRelativePath),
        changedPhotos: plan.photos.filter((photo) => manifestEntries(plan.manifest).some((entry) => entry.sourcePath === photo.sourceRelativePath)).map((photo) => photo.sourceRelativePath),
        removedPhotos: plan.removedPaths,
        revision: published.revision,
        generationID: plan.generationID,
        uploadedPhotos: [...new Set(uploadedPhotos)].sort((left, right) => left.localeCompare(right)),
      }
    } catch (error) {
      if (started && !committed) await this.client.fail(plan.generationID, error)
      throw error
    }
  }

  private async reconcileWithPublicationLease(
    targetDirectories?: string[],
    preservedSettings?: PublishSettings,
  ): Promise<{ changed: boolean; photos: number; generationID?: string; uploadedPhotos: string[] }> {
    if (!existsSync(this.config.imageDirectory)) {
      throw new Error(`Image directory does not exist: ${this.config.imageDirectory}`)
    }
    await mkdir(this.config.stateDirectory, { recursive: true })
    const state = await loadState(this.stateFile)
    const featuredConfig = preservedSettings
      ? {
          paths: preservedSettings.photos,
          fingerprint: createHash('sha256').update(JSON.stringify(preservedSettings)).digest('hex'),
        }
      : await readFeaturedConfig(this.config.imageDirectory, this.logger)
    const configuredFeaturedPaths = featuredConfig.paths
    this.logger.info('reconcile-start', {
      mode: targetDirectories ? 'targeted' : 'automatic',
      requestedDirectories: targetDirectories ?? [],
      knownPhotos: Object.keys(state.photos).length,
      manifestReady: state.manifestReady,
    })
    let scopes = targetDirectories
      ? collapseTargets(targetDirectories.map(normalizeTarget))
      : await this.detectDivergence(state)
    if (!targetDirectories && scopes.length === 0 && state.selectionConfigFingerprint !== featuredConfig.fingerprint) {
      scopes = ['']
    }

    this.logger.info('reconcile-scopes', { scopes })
    if (scopes.length === 0) {
      selectKnownFeaturedPaths(
        configuredFeaturedPaths,
        new Set(Object.keys(state.photos)),
        this.config.imageDirectory,
        this.logger,
      )
      this.logger.info('reconcile-skip', {
        reason: 'no-divergence',
        photos: Object.keys(state.photos).length,
      })
      return { changed: false, photos: Object.keys(state.photos).length, uploadedPhotos: [] }
    }

    const previousStatePhotos = Object.values(state.photos)
    const plans = await this.buildPlans(scopes, state)
    const desired = this.desiredPhotos(state, plans)
    const featuredPaths = preservedSettings
      ? preservedSettings.photos
      : selectKnownFeaturedPaths(
          configuredFeaturedPaths,
          new Set(desired.keys()),
          this.config.imageDirectory,
          this.logger,
        )
    const oldRecords = [
      ...previousStatePhotos,
      ...plans.flatMap((plan) => plan.catalog),
    ]
    let activePlan: ScopePlan | undefined
    const uploadedPhotos: string[] = []

    state.published = false
    state.lastError = undefined
    try {
      for (const plan of plans) {
        activePlan = plan
        this.logger.info('generation-start', {
          scopePath: plan.scopePath,
          generationID: plan.generationID,
          directories: plan.snapshots.size,
          photos: plan.photos.length,
          fingerprint: plan.fingerprint,
        })
        await this.client.beginGeneration(plan.generationID, plan.fingerprint, plan.photos.length, plan.scopePath)
        this.markPlanBuilding(state, plan)
        await saveState(this.stateFile, state)

        let stagedPhotos = 0
        for (const photo of plan.photos) {
          if (await this.reconcileMedia(photo, state)) uploadedPhotos.push(photo.sourceRelativePath)
          await this.client.stagePhoto(plan.generationID, photo.id, photoPayload(photo))
          const stagedState = photoState(photo)
          state.photos[photo.sourceRelativePath] = stagedState
          const directory = directoryPath(photo.sourceRelativePath)
          const directoryState = state.directories[directory]
          if (directoryState) directoryState.photos[photo.sourceRelativePath] = stagedState
          // The manifest is intentionally durable after each database stage.
          // An interrupted run can therefore resume from the same generation
          // and object keys without rebuilding unrelated directories.
          await saveState(this.stateFile, state)
          stagedPhotos += 1
          if (stagedPhotos === 1 || stagedPhotos === plan.photos.length || stagedPhotos % 25 === 0) {
            this.logger.info('generation-progress', {
              scopePath: plan.scopePath,
              generationID: plan.generationID,
              completed: stagedPhotos,
              total: plan.photos.length,
            })
          }
          this.logger.debug('photo-staged', {
            scopePath: plan.scopePath,
            generationID: plan.generationID,
            sourcePath: photo.sourceRelativePath,
            photoID: photo.id,
          })
        }

        const albumPaths = new Set(plan.photos.flatMap((photo) => photo.albums))
        for (const path of [...albumPaths].sort()) {
          await this.client.stageAlbum(plan.generationID, path, albumPayload(plan.photos, path))
        }
        this.logger.info('albums-staged', {
          scopePath: plan.scopePath,
          generationID: plan.generationID,
          albums: albumPaths.size,
        })

        if (preservedSettings) {
          await this.client.publishWithSettings(plan.generationID, {
            title: preservedSettings.title,
            subtitle: preservedSettings.subtitle,
            photos: featuredPaths,
          })
        } else {
          await this.client.publish(plan.generationID, featuredPaths)
        }
        this.logger.info('generation-published', {
          scopePath: plan.scopePath,
          generationID: plan.generationID,
          photos: plan.photos.length,
        })
        this.finalizePlan(state, plan)
        await saveState(this.stateFile, state)
      }

      state.assets = {}
      for (const [fingerprint, photo] of desired) {
        if (!state.assets[fingerprint]) state.assets[fingerprint] = photo
      }
      state.libraryFingerprint = stateFingerprint([...desired.values()])
      state.selectionConfigFingerprint = featuredConfig.fingerprint
      state.generationId = plans.at(-1)?.generationID
      state.generationFingerprint = plans.at(-1)?.fingerprint
      state.published = true
      state.manifestReady = true
      state.lastError = undefined
      await saveState(this.stateFile, state)

      // Database publication is already complete at this point. Object cleanup
      // is best-effort so a transient Garage error cannot make the manifest
      // claim that the active database was not published.
      try {
        await this.removeStaleObjects(oldRecords, [...desired.values()])
      } catch (error) {
        this.logger.error('stale-object-cleanup-failed', errorFields(error))
      }
      this.logger.info('reconcile-published', {
        photos: desired.size,
        generationID: plans.at(-1)?.generationID,
      })
      return {
        changed: true,
        photos: desired.size,
        generationID: plans.at(-1)?.generationID,
        uploadedPhotos: [...new Set(uploadedPhotos)].sort((left, right) => left.localeCompare(right)),
      }
    } catch (error) {
      state.published = false
      state.lastError = String(error)
      if (activePlan) {
        const sync = state.syncs[activePlan.scopePath]
        if (sync) sync.error = String(error)
      }
      await saveState(this.stateFile, state)
      if (activePlan) await this.client.fail(activePlan.generationID, error)
      this.logger.error('reconcile-failed', {
        scopePath: activePlan?.scopePath,
        generationID: activePlan?.generationID,
        ...errorFields(error),
      })
      throw error
    }
  }

  private async detectDivergence(state: GeneratorState) {
    if (!state.manifestReady) return ['']
    const snapshots = await snapshotDirectories(this.config.imageDirectory, this.ignoredDirectories)
    this.logger.debug('directory-scan-complete', {
      directories: snapshots.size,
      files: [...snapshots.values()].reduce((total, snapshot) => total + Object.keys(snapshot.files).length, 0),
      images: [...snapshots.values()].reduce((total, snapshot) => total + snapshot.images.length, 0),
    })
    const targets: string[] = []

    for (const [directory, snapshot] of snapshots) {
      const currentSignature = directorySignature(snapshot.files)
      const record = state.directories[directory]
      if (!record || record.signature !== currentSignature || record.status === 'building') {
        targets.push(targetForDirectory(directory))
      }
      if ([...Object.values(record?.photos ?? {})].some((photo) => photo.thumbnailVersion !== this.config.thumbnailVersion)) {
        targets.push(targetForDirectory(directory))
      }
    }
    for (const [directory, record] of Object.entries(state.directories)) {
      if (!snapshots.has(directory) || record.status === 'building') targets.push(targetForDirectory(directory))
    }
    for (const sync of Object.values(state.syncs)) {
      if (sync.status === 'building') targets.push(sync.scopePath === '' ? '' : sync.scopePath)
    }
    return collapseTargets(targets)
  }

  private async snapshotsForScope(scopePath: string) {
    try {
      if (pathIsExcluded(scopePath, this.excludedDirectories)) {
        return new Map<string, DirectorySnapshot>()
      }
      if (scopePath === '') return snapshotDirectories(this.config.imageDirectory, this.ignoredDirectories)
      return snapshotDirectory(this.config.imageDirectory, scopePath === '.' ? '' : scopePath, scopePath !== '.', this.ignoredDirectories)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return new Map<string, DirectorySnapshot>()
      throw error
    }
  }

  private async buildPlans(scopes: string[], state: GeneratorState): Promise<ScopePlan[]> {
    const snapshotsByScope = new Map<string, Map<string, DirectorySnapshot>>()
    for (const scope of scopes) snapshotsByScope.set(scope, await this.snapshotsForScope(scope))

    // The manifest is the authority for paths outside the target scopes. This
    // set is enough to prevent a moved file from stealing the identity of a
    // duplicate that still exists in an untouched directory.
    const currentSourcePaths = new Set(Object.keys(state.photos))
    for (const scope of scopes) {
      for (const sourcePath of [...currentSourcePaths]) {
        if (sourceInScope(sourcePath, scope)) currentSourcePaths.delete(sourcePath)
      }
    }
    for (const snapshots of snapshotsByScope.values()) {
      for (const imagePath of [...snapshots.values()].flatMap((snapshot) => snapshot.images)) {
        currentSourcePaths.add(relativePath(this.config.imageDirectory, imagePath))
      }
    }

    const plans: ScopePlan[] = []
    for (const scopePath of scopes) {
      const snapshots = snapshotsByScope.get(scopePath) ?? new Map<string, DirectorySnapshot>()
      const catalog = await this.client.catalog(scopePath)
      const catalogBySource = new Map(catalog.filter((photo) => photo.sourcePath).map((photo) => [photo.sourcePath!, photo]))
      const assetCandidates = this.assetCandidates(state, catalog, currentSourcePaths)
      const sync = state.syncs[scopePath]
      const generationID = sync?.status === 'building' ? sync.generationId : randomUUID()
      const imagePaths = [...snapshots.values()]
        .flatMap((snapshot) => snapshot.images)
        .sort((left, right) => left.localeCompare(right))
      this.logger.info('scope-scan-start', {
        scopePath,
        directories: snapshots.size,
        images: imagePaths.length,
        catalogPhotos: catalog.length,
      })
      let scannedPhotos = 0
      const photos = await mapWithConcurrency(imagePaths, maxConcurrentPhotoScans, async (sourcePath) => {
        const sourceRelativePath = relativePath(this.config.imageDirectory, sourcePath)
        const sourceCatalog = catalogBySource.get(sourceRelativePath)
        const prior = state.photos[sourceRelativePath] || (
          sourceCatalog ? catalogState(sourceCatalog, sourceCatalog.fingerprint || '', sourceRelativePath) : undefined
        )
        const photo = await scanPhoto(
          this.config.imageDirectory,
          sourcePath,
          prior,
          undefined,
          generationID,
          this.config.thumbnailVersion,
          assetCandidates,
        )
        const matchedAsset = sameFingerprint(prior, photo.sourceFingerprint)
          ? prior
          : assetCandidates.get(photo.sourceFingerprint)
        photo.needsOriginalUpload = !matchedAsset && (
          !sourceCatalog || Boolean(sourceCatalog.fingerprint && sourceCatalog.fingerprint !== photo.sourceFingerprint)
        )
        const thumbnailKnown = Boolean(matchedAsset?.thumbnailKey) && matchedAsset?.thumbnailVersion === this.config.thumbnailVersion
        photo.needsThumbnail = !thumbnailKnown
        if (sourceCatalog && !sourceCatalog.fingerprint) {
          // Legacy rows did not have fingerprints. Keep their established
          // object keys while the first manifest is being recorded.
          photo.id = sourceCatalog.photoId || photo.id
          photo.originalKey = sourceCatalog.originalKey || sourceCatalog.key
          photo.needsOriginalUpload = false
          if (sourceCatalog.thumbnailKey) {
            photo.thumbnailKey = sourceCatalog.thumbnailKey
            photo.needsThumbnail = false
          }
        }
        scannedPhotos += 1
        if (scannedPhotos === 1 || scannedPhotos === imagePaths.length || scannedPhotos % 25 === 0) {
          this.logger.info('photo-scan-progress', {
            scopePath,
            completed: scannedPhotos,
            total: imagePaths.length,
          })
        }
        this.logger.debug('photo-scanned', {
          scopePath,
          sourcePath: sourceRelativePath,
          photoID: photo.id,
          fingerprint: photo.sourceFingerprint,
          needsOriginalUpload: photo.needsOriginalUpload,
          needsThumbnail: photo.needsThumbnail,
        })
        return photo
      })

      this.logger.info('scope-scan-complete', {
        scopePath,
        images: photos.length,
      })

      plans.push({
        scopePath,
        generationID,
        fingerprint: fingerprintLibrary(photos),
        snapshots,
        catalog,
        photos,
      })
    }
    return plans
  }

  private assetCandidates(state: GeneratorState, catalog: CatalogPhoto[], currentSourcePaths: Set<string>) {
    const candidates = new Map<string, GeneratorPhotoState>()
    const add = (candidate: GeneratorPhotoState) => {
      if (candidate.sourceFingerprint && !currentSourcePaths.has(candidate.sourcePath)) {
        candidates.set(candidate.sourceFingerprint, candidate)
      }
    }
    for (const candidate of Object.values(state.assets)) add(candidate)
    for (const candidate of catalog) {
      if (candidate.fingerprint && candidate.sourcePath && !currentSourcePaths.has(candidate.sourcePath)) {
        add(catalogState(candidate, candidate.fingerprint, candidate.sourcePath))
      }
    }
    return candidates
  }

  private desiredPhotos(state: GeneratorState, plans: ScopePlan[]) {
    const desired = new Map(Object.entries(state.photos).filter(([sourcePath]) => (
      !plans.some((plan) => sourceInScope(sourcePath, plan.scopePath))
    )))
    for (const plan of plans) {
      for (const [sourcePath, photo] of photoStateMap(plan.photos)) desired.set(sourcePath, photo)
    }
    return desired
  }

  private markPlanBuilding(state: GeneratorState, plan: ScopePlan) {
    state.generationId = plan.generationID
    state.generationFingerprint = plan.fingerprint
    state.syncs[plan.scopePath] = {
      scopePath: plan.scopePath,
      generationId: plan.generationID,
      fingerprint: plan.fingerprint,
      status: 'building',
    }
    for (const [directory, snapshot] of plan.snapshots) {
      const existing = state.directories[directory] ?? this.emptyDirectoryState(directory)
      existing.files = snapshot.files
      existing.signature = directorySignature(snapshot.files)
      existing.status = 'building'
      existing.generationId = plan.generationID
      existing.error = undefined
      state.directories[directory] = existing
    }
    for (const [directory, existing] of Object.entries(state.directories)) {
      if (directoryInScope(directory, plan.scopePath)) {
        existing.status = 'building'
        existing.generationId = plan.generationID
        existing.error = undefined
      }
    }
  }

  private finalizePlan(state: GeneratorState, plan: ScopePlan) {
    for (const sourcePath of Object.keys(state.photos)) {
      if (sourceInScope(sourcePath, plan.scopePath)) delete state.photos[sourcePath]
    }
    for (const [sourcePath, photo] of photoStateMap(plan.photos)) state.photos[sourcePath] = photo

    for (const directory of Object.keys(state.directories)) {
      if (directoryInScope(directory, plan.scopePath) && !plan.snapshots.has(directory)) delete state.directories[directory]
    }
    for (const [directory, snapshot] of plan.snapshots) {
      const photos = Object.fromEntries(
        plan.photos
          .filter((photo) => directoryPath(photo.sourceRelativePath) === directory)
          .map((photo) => [photo.sourceRelativePath, photoState(photo)]),
      )
      state.directories[directory] = {
        path: directory,
        signature: directorySignature(snapshot.files),
        files: snapshot.files,
        sourceFingerprint: stateFingerprint(Object.values(photos)),
        photos,
        generationId: plan.generationID,
        status: 'published',
      } satisfies GeneratorDirectoryState
    }
    state.syncs[plan.scopePath] = {
      scopePath: plan.scopePath,
      generationId: plan.generationID,
      fingerprint: plan.fingerprint,
      status: 'published',
    }
  }

  private emptyDirectoryState(path: string): GeneratorDirectoryState {
    return {
      path,
      signature: '',
      files: {},
      sourceFingerprint: stateFingerprint([]),
      photos: {},
      status: 'building',
    }
  }

  private async reconcileMedia(photo: DiscoveredPhoto, state: GeneratorState) {
    const previous = state.photos[photo.sourceRelativePath]
    let originalUploaded = false
    let originalAction = 'reused'
    if (photo.needsOriginalUpload) {
      if (!(await this.client.headOriginal(photo.originalKey))) {
        await this.client.uploadOriginal(photo.originalKey, await readFile(photo.sourcePath), photo.contentType)
        originalUploaded = true
        originalAction = 'uploaded'
      } else {
        originalAction = 'already-present'
      }
    } else if (!(previous?.originalUploaded ?? false) && !(await this.client.headOriginal(photo.originalKey))) {
      await this.client.uploadOriginal(photo.originalKey, await readFile(photo.sourcePath), photo.contentType)
      originalUploaded = true
      originalAction = 'uploaded'
    } else if (!(previous?.originalUploaded ?? false)) {
      originalAction = 'already-present'
    }

    const thumbnailKnown = previous?.thumbnailUploaded && previous.thumbnailKey === photo.thumbnailKey && previous.thumbnailVersion === photo.thumbnailVersion
    let thumbnailAction = 'reused'
    if (photo.needsThumbnail || !thumbnailKnown) {
      if (await this.client.headThumbnail(photo.thumbnailKey)) {
        thumbnailAction = 'already-present'
      } else {
        const thumbnail = await sharp(photo.sourcePath)
          .rotate()
          .resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true })
          .webp({ quality: 86 })
          .toBuffer()
        await this.client.uploadThumbnail(photo.thumbnailKey, thumbnail)
        thumbnailAction = 'generated-and-uploaded'
      }
    }
    this.logger.debug('media-reconciled', {
      sourcePath: photo.sourceRelativePath,
      original: originalAction,
      thumbnail: thumbnailAction,
    })
    return originalUploaded
  }

  private async removeStaleObjects(oldRecords: Array<CatalogPhoto | GeneratorPhotoState>, current: GeneratorPhotoState[]) {
    const originalKeys = new Set(current.map((photo) => photo.originalKey))
    const thumbnailKeys = new Set(current.map((photo) => photo.thumbnailKey))
    const seenOriginals = new Set<string>()
    const seenThumbnails = new Set<string>()
    for (const photo of oldRecords) {
      const originalKey = 'key' in photo ? (photo.originalKey || photo.key) : photo.originalKey
      if (originalKey && !originalKeys.has(originalKey) && !seenOriginals.has(originalKey)) {
        seenOriginals.add(originalKey)
        await this.client.deleteOriginal(originalKey)
      }
      const thumbnailKey = 'thumbnailKey' in photo ? photo.thumbnailKey : undefined
      if (thumbnailKey && !thumbnailKeys.has(thumbnailKey) && !seenThumbnails.has(thumbnailKey)) {
        seenThumbnails.add(thumbnailKey)
        await this.client.deleteThumbnail(thumbnailKey)
      }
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
    excludedDirectories: parseExcludedDirectories(environment.GENERATOR_EXCLUDED_DIRECTORIES),
    backendURL: environment.GENERATOR_BACKEND_URL?.trim() || 'http://backend:4000',
    sitePassword,
    thumbnailVersion: environment.THUMBNAIL_VERSION?.trim() || 'sharp-webp-v1',
    debounceMilliseconds: Number(environment.GENERATOR_DEBOUNCE_MS || 2000),
    logLevel: parseLogLevel(environment.GENERATOR_LOG_LEVEL),
  }
}
