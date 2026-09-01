import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathIsExcluded } from './exclusions.js'
import { discoverImages, relativePath } from './scanner.js'
import type { CatalogPhoto } from './types.js'

export interface ProductionManifest {
  version: 1
  source: 'production-catalog'
  syncedAt: string
  sourcePaths: string[]
}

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

export async function loadProductionManifest(stateDirectory: string): Promise<ProductionManifest> {
  const contents = await readFile(join(stateDirectory, manifestFilename), 'utf8')
  try {
    const value = JSON.parse(contents) as Partial<ProductionManifest>
    if (
      value.version !== 1 ||
      value.source !== 'production-catalog' ||
      typeof value.syncedAt !== 'string' ||
      Number.isNaN(Date.parse(value.syncedAt)) ||
      !Array.isArray(value.sourcePaths) ||
      !value.sourcePaths.every((path) => typeof path === 'string')
    ) {
      throw new Error('invalid shape')
    }
    for (const sourcePath of value.sourcePaths) validateSourcePath(sourcePath)
    return value as ProductionManifest
  } catch {
    throw new Error('local production manifest is invalid')
  }
}

export async function refreshProductionManifest(
  stateDirectory: string,
  loadCatalog: () => Promise<CatalogPhoto[]>,
  now = new Date(),
): Promise<ProductionManifest> {
  const catalog = await loadCatalog()
  const sourcePaths = catalog
    .map((photo) => photo.sourcePath)
    .filter((path): path is string => Boolean(path))
  for (const sourcePath of sourcePaths) validateSourcePath(sourcePath)
  const manifest: ProductionManifest = {
    version: 1,
    source: 'production-catalog',
    syncedAt: now.toISOString(),
    sourcePaths: [...new Set(sourcePaths)]
      .sort((left, right) => left.localeCompare(right)),
  }
  await mkdir(stateDirectory, { recursive: true })
  const path = join(stateDirectory, manifestFilename)
  const temporary = join(stateDirectory, `.${manifestFilename}.${process.pid}.tmp`)
  await writeFile(temporary, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  await rename(temporary, path)
  return manifest
}

export async function inventoryAgainstManifest(
  photoRoot: string,
  targets: string[],
  manifest: ProductionManifest,
  excludedDirectories: ReadonlySet<string> = new Set(),
): Promise<TargetInventory[]> {
  const productionPaths = new Set(manifest.sourcePaths)
  const inventory: TargetInventory[] = []

  for (const target of targets) {
    const localPaths = (await discoverImages(
      join(photoRoot, target),
      photoRoot,
      excludedDirectories,
    ))
      .map((path) => relativePath(photoRoot, path))
    const newPhotos = localPaths.filter((path) => !productionPaths.has(path)).length
    const productionRemovals = manifest.sourcePaths.filter((path) => (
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
