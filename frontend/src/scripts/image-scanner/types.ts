export type MetadataValue = string | string[]

export interface PhotoSidecar {
   title?: string
   alt?: string
   date?: string
   location?: string
   type?: string
   tags?: string[]
   albums?: string[]
   featured?: boolean
   metadata?: Record<string, MetadataValue>
   [key: string]: unknown
}

export interface GeneratedPhoto {
   id: string
   sourcePath: string
   title: string
   alt: string
   date?: string
   location?: string
   type?: string
   tags: string[]
   albums: string[]
   directAlbums: string[]
   albumRefs: GeneratedAlbum[]
   featured: boolean
   metadata: Record<string, MetadataValue>
   image: string
   storageKey: string
   fullImage?: string
}

export interface GeneratedAlbum {
   id: string
   title: string
   parent?: string
   path: string[]
   depth: number
   source: 'filesystem' | 'tag'
}

export interface ExistingAlbum {
   title?: string
   description?: string
   date?: string
   tags?: string[]
   body?: string
}

export interface CachedAsset {
   id: string
   storageKey: string
}

export interface ScanManifest {
   fingerprint: string
   photoCount: number
   albumCount: number
   fileVersions?: Record<string, string>
   photoVersions?: Record<string, string>
   sourceVersions?: Record<string, string>
   storageTarget?: string
   thumbnailVersion?: string
   assets?: Record<string, CachedAsset>
   assetKeys?: Record<string, string>
}

export interface PhotoLibraryFingerprint {
   fingerprint: string
   photoVersions: Record<string, string>
   sourceVersions: Record<string, string>
   sourceFileVersions: Record<string, string>
}

export interface ImageDiscoveryProgress {
   directories: number
   images: number
}
