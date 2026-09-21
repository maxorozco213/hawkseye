import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathIsExcluded } from '../library/exclusions.js'
import { discoverImages, relativePath } from '../library/scanner.js'
import type { CatalogManifest, CatalogManifestEntry, CatalogPhoto } from '../shared/types.js'

export interface ProductionManifestV1 {
  version: 1
  source: 'production-catalog'
  syncedAt: string
  sourcePaths: string[]
}

export interface ProductionManifestEntry extends CatalogManifestEntry {
  sourcePath: string
  originalKey: string
  thumbnailKey: string
  fingerprint: string
  thumbnailVersion: string
}

export interface ProductionManifestV2 {
  version: 2
  source: 'production-catalog'
  syncedAt: string
  revision: number
  entries: ProductionManifestEntry[]
}

export type ProductionManifest = ProductionManifestV1 | ProductionManifestV2

export interface TargetInventory {
  target: string
  localPhotos: number
  newPhotos: number
  productionRemovals: number
}

export function formatInventorySummary(
  manifest: ProductionManifest,
  inventory: TargetInventory[],
): string[] {
  const lines = [`Production manifest synced: ${manifest.syncedAt}`]
  let localPhotos = 0
  let newPhotos = 0
  let productionRemovals = 0
  for (const target of inventory) {
    localPhotos += target.localPhotos
    newPhotos += target.newPhotos
    productionRemovals += target.productionRemovals
    const removalLabel = `${target.productionRemovals} production removal${target.productionRemovals === 1 ? '' : 's'}`
    lines.push(`  ${target.target}: ${target.localPhotos} local, ${target.newPhotos} new, ${removalLabel}`)
  }
  const removalLabel = `${productionRemovals} production removal${productionRemovals === 1 ? '' : 's'}`
  lines.push(`  Total: ${localPhotos} local, ${newPhotos} new, ${removalLabel}`)
  return lines
}

const manifestFilename = 'production-manifest.json'

function validateSourcePath(sourcePath: string) {
  const segments = sourcePath.split('/')
  if (
    sourcePath.startsWith('/') ||
    sourcePath.includes('\\') ||
    sourcePath.includes('\0') ||
    segments.some((segment) => segment === '' || segment === '.' || segment === '..')
  ) {
    throw new Error(`invalid production catalog source path: ${sourcePath}`)
  }
}

export function manifestSourcePaths(manifest: ProductionManifest): string[] {
  return manifest.version === 1
    ? manifest.sourcePaths
    : manifest.entries.map((entry) => entry.sourcePath)
}

export function manifestEntries(manifest: ProductionManifest): ProductionManifestEntry[] {
  if (manifest.version === 2) return manifest.entries
  return manifest.sourcePaths.map((sourcePath) => ({
    sourcePath,
    originalKey: `library/${sourcePath}`,
    thumbnailKey: '',
    fingerprint: '',
    thumbnailVersion: '',
  }))
}

export function manifestRevision(manifest: ProductionManifest): number | undefined {
  return manifest.version === 2 ? manifest.revision : undefined
}

export function requireManifestRevision(manifest: ProductionManifest): number {
  const revision = manifestRevision(manifest)
  if (revision === undefined) {
    throw new Error('local production manifest has no catalog revision; run --sync-manifest before publishing')
  }
  return revision
}

export async function loadProductionManifest(stateDirectory: string): Promise<ProductionManifest> {
  const contents = await readFile(join(stateDirectory, manifestFilename), 'utf8')
  try {
    const value = JSON.parse(contents) as Partial<ProductionManifest>
    if (value.source !== 'production-catalog' || typeof value.syncedAt !== 'string' || Number.isNaN(Date.parse(value.syncedAt))) {
      throw new Error('invalid shape')
    }
    if (value.version === 1) {
      if (!Array.isArray(value.sourcePaths) || !value.sourcePaths.every((path) => typeof path === 'string')) throw new Error('invalid shape')
      for (const sourcePath of value.sourcePaths) validateSourcePath(sourcePath)
      return value as ProductionManifestV1
    }
    if (value.version !== 2 || !Number.isSafeInteger(value.revision) || Number(value.revision) < 1 || !Array.isArray(value.entries)) {
      throw new Error('invalid shape')
    }
    const entries = value.entries as unknown[]
    if (!entries.every(isProductionManifestEntry)) throw new Error('invalid shape')
    for (const entry of entries) validateSourcePath(entry.sourcePath)
    return value as ProductionManifestV2
  } catch {
    throw new Error('local production manifest is invalid')
  }
}

export async function refreshProductionManifest(
  stateDirectory: string,
  loadCatalog: () => Promise<CatalogPhoto[] | CatalogManifest>,
  now = new Date(),
): Promise<ProductionManifest> {
  const catalog = await loadCatalog()
  const manifest: ProductionManifest = Array.isArray(catalog)
    ? {
        version: 1,
        source: 'production-catalog',
        syncedAt: now.toISOString(),
        sourcePaths: [...new Set(catalog.map((photo) => photo.sourcePath).filter((path): path is string => Boolean(path)))].sort((left, right) => left.localeCompare(right)),
      }
    : {
        version: 2,
        source: 'production-catalog',
        syncedAt: now.toISOString(),
        revision: catalog.revision,
        entries: catalog.photos
          .map((entry) => ({
            sourcePath: entry.sourcePath,
            originalKey: entry.originalKey ?? `library/${entry.sourcePath}`,
            thumbnailKey: entry.thumbnailKey ?? '',
            fingerprint: entry.fingerprint ?? '',
            thumbnailVersion: entry.thumbnailVersion ?? '',
          }))
          .sort((left, right) => left.sourcePath.localeCompare(right.sourcePath)),
      }
  for (const sourcePath of manifestSourcePaths(manifest)) validateSourcePath(sourcePath)
  await saveProductionManifest(stateDirectory, manifest)
  return manifest
}

export async function saveProductionManifest(stateDirectory: string, manifest: ProductionManifest) {
  await mkdir(stateDirectory, { recursive: true })
  const path = join(stateDirectory, manifestFilename)
  const temporary = join(stateDirectory, `.${manifestFilename}.${process.pid}.tmp`)
  await writeFile(temporary, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  await rename(temporary, path)
}

export async function mergeProductionManifest(
  stateDirectory: string,
  manifest: ProductionManifest,
  upserts: ProductionManifestEntry[],
  removals: string[],
  revision: number,
  now = new Date(),
): Promise<ProductionManifestV2> {
  if (manifest.version !== 2) {
    throw new Error('local production manifest has no catalog revision; run --sync-manifest before publishing')
  }
  if (!Number.isSafeInteger(revision) || revision < 1) throw new Error('backend returned an invalid catalog revision')
  const entries = new Map(manifest.entries.map((entry) => [entry.sourcePath, entry]))
  for (const sourcePath of removals) {
    validateSourcePath(sourcePath)
    entries.delete(sourcePath)
  }
  for (const entry of upserts) {
    validateSourcePath(entry.sourcePath)
    if (!isProductionManifestEntry(entry as unknown)) throw new Error(`invalid production manifest entry: ${entry.sourcePath}`)
    entries.set(entry.sourcePath, entry)
  }
  const merged: ProductionManifestV2 = {
    version: 2,
    source: 'production-catalog',
    syncedAt: now.toISOString(),
    revision,
    entries: [...entries.values()].sort((left, right) => left.sourcePath.localeCompare(right.sourcePath)),
  }
  await saveProductionManifest(stateDirectory, merged)
  return merged
}

export async function inventoryAgainstManifest(
  photoRoot: string,
  targets: string[],
  manifest: ProductionManifest,
  excludedDirectories: ReadonlySet<string> = new Set(),
): Promise<TargetInventory[]> {
  const productionPaths = new Set(manifestSourcePaths(manifest))
  const inventory: TargetInventory[] = []

  for (const target of targets) {
    const localPaths = (await discoverImages(
      join(photoRoot, target),
      photoRoot,
      excludedDirectories,
    ))
      .map((path) => relativePath(photoRoot, path))
    const newPhotos = localPaths.filter((path) => !productionPaths.has(path)).length
    const productionRemovals = manifestSourcePaths(manifest).filter((path) => (
      (path === target || path.startsWith(`${target}/`)) &&
      pathIsExcluded(path, excludedDirectories)
    )).length
    inventory.push({
      target,
      localPhotos: localPaths.length,
      newPhotos,
      productionRemovals,
    })
  }

  return inventory
}

function isProductionManifestEntry(value: unknown): value is ProductionManifestEntry {
  if (!value || typeof value !== 'object') return false
  const entry = value as Record<string, unknown>
  return typeof entry.sourcePath === 'string'
    && typeof entry.originalKey === 'string'
    && typeof entry.thumbnailKey === 'string'
    && typeof entry.fingerprint === 'string'
    && typeof entry.thumbnailVersion === 'string'
}
