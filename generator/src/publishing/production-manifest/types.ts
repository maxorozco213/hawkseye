import type { CatalogManifestEntry } from '../../shared/types.js'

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
