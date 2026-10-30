import type { DirectorySnapshot } from '../../library/scanner.js'
import type {
  CatalogPhoto,
  DiscoveredPhoto,
  GeneratorPhotoState,
  GeneratorState,
} from '../../shared/types.js'
import type { PublishSettings } from '../backend-client.js'
import type { ProductionManifest } from '../production-manifest.js'

export interface ScopePlan {
  scopePath: string
  generationID: string
  fingerprint: string
  snapshots: Map<string, DirectorySnapshot>
  catalog: CatalogPhoto[]
  photos: DiscoveredPhoto[]
}

export type DeltaPublishMode = 'append' | 'full' | 'photos'

export interface DeltaPublishResult {
  changed: boolean
  newPhotos: string[]
  changedPhotos: string[]
  removedPhotos: string[]
  revision: number
  generationID?: string
  uploadedPhotos: string[]
}

export interface DeltaPlan {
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
