import type { GeneratorLogLevel } from './logger.js'

export type MetadataValue = string | string[]

export interface PhotoSidecar {
  title?: string
  alt?: string
  date?: string
  location?: string
  type?: string
  tags?: string[]
  albums?: string[]
  metadata?: Record<string, MetadataValue>
  [key: string]: unknown
}

export interface AlbumRef {
  path: string
  title: string
  parent?: string
  depth: number
  source: 'filesystem' | 'tag'
}

export interface DiscoveredPhoto {
  id: string
  sourcePath: string
  sourceRelativePath: string
  sourceFingerprint: string
  title: string
  alt: string
  date?: string
  location?: string
  type?: string
  tags: string[]
  albums: string[]
  albumRefs: AlbumRef[]
  metadata: Record<string, MetadataValue>
  contentType: string
  size: number
  modifiedAtMs: number
  createdAtMs: number
  metadataSignature: string
  width: number
  height: number
  format: string
  originalKey: string
  thumbnailKey: string
  thumbnailVersion: string
  needsOriginalUpload: boolean
  needsThumbnail: boolean
}

export interface GeneratorPhotoState {
  id: string
  sourcePath: string
  sourceFingerprint: string
  originalKey: string
  thumbnailKey: string
  width: number
  height: number
  contentType: string
  size: number
  thumbnailVersion: string
  originalUploaded: boolean
  thumbnailUploaded: boolean
  fileSize?: number
  modifiedAtMs?: number
  createdAtMs?: number
  metadataSignature?: string
}

export interface GeneratorDirectoryState {
  path: string
  signature: string
  files: Record<string, string>
  sourceFingerprint: string
  photos: Record<string, GeneratorPhotoState>
  generationId?: string
  status: 'building' | 'published'
  error?: string
}

export interface GeneratorSyncState {
  scopePath: string
  generationId: string
  fingerprint: string
  status: 'building' | 'published'
  error?: string
}

export interface GeneratorState {
  version: 2
  libraryFingerprint: string
  selectionConfigFingerprint?: string
  generationId?: string
  generationFingerprint?: string
  published: boolean
  photos: Record<string, GeneratorPhotoState>
  assets: Record<string, GeneratorPhotoState>
  directories: Record<string, GeneratorDirectoryState>
  syncs: Record<string, GeneratorSyncState>
  manifestReady: boolean
  lastError?: string
  updatedAt: string
}

export interface CatalogPhoto {
  capturedAt?: string
  metadata?: Record<string, string[]>
  photoId?: string
  sourcePath?: string
  originalKey?: string
  thumbnailKey?: string
  fingerprint?: string
  width?: number
  height?: number
  thumbnailVersion?: string
  size?: number
  key: string
}

export interface CatalogManifestEntry {
  sourcePath: string
  originalKey?: string
  thumbnailKey?: string
  fingerprint?: string
  thumbnailVersion?: string
}

export interface CatalogManifest {
  revision: number
  photos: CatalogManifestEntry[]
}

export type GenerationMode = 'replace' | 'append' | 'delta'

export interface GenerationPhotoPayload {
  sourcePath: string
  originalKey: string
  thumbnailKey: string
  fingerprint: string
  width: number
  height: number
  thumbnailVersion: string
  title: string
  alt: string
  date?: string
  location?: string
  type?: string
  contentType: string
  size: number
  tags: string[]
  albums: string[]
  metadata: Record<string, string[]>
}

export interface GenerationAlbumPayload {
  title: string
  parent?: string
  description?: string
  date?: string
  coverKey: string
  depth: number
  featured: boolean
  source: 'filesystem' | 'tag'
  tags: string[]
}

export interface GeneratorConfig {
  imageDirectory: string
  stateDirectory: string
  excludedDirectories?: string[]
  backendURL: string
  sitePassword: string
  thumbnailVersion: string
  debounceMilliseconds: number
  logLevel?: GeneratorLogLevel
}
