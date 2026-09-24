import type { ProductionManifest, ProductionManifestEntry, TargetInventory } from './types.js'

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

export function validateSourcePath(sourcePath: string) {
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

export function isProductionManifestEntry(value: unknown): value is ProductionManifestEntry {
  if (!value || typeof value !== 'object') return false
  const entry = value as Record<string, unknown>
  return typeof entry.sourcePath === 'string'
    && typeof entry.originalKey === 'string'
    && typeof entry.thumbnailKey === 'string'
    && typeof entry.fingerprint === 'string'
    && typeof entry.thumbnailVersion === 'string'
}
