export interface CatalogPhoto {
   id?: number
   key: string
   sourcePath?: string
   originalKey?: string
   thumbnailKey?: string
   fingerprint?: string
   width: number
   height: number
   thumbnailVersion?: string
   title: string
   alt: string
   description?: string
   capturedAt?: string
   location?: string
   contentType?: string
   size?: number
   tags?: string[]
   albums?: string[]
   metadata?: Record<string, string[]>
   url?: string
   thumbnailUrl?: string
   photoId?: string
}

export interface CatalogAlbum {
   id?: number
   path: string
   title: string
   parent?: string
   description?: string
   date?: string
   endDate?: string
   location?: string
   coverKey?: string
   photoCount?: number
   depth?: number
   featured?: boolean
   source?: string
   tags?: string[]
}

export interface PhotoPage {
   photos: CatalogPhoto[]
   page: number
   pageSize: number
   hasMore: boolean
   nextPage?: string
}

export interface SiteSettings {
   title: string
   subtitle: string
   photos?: string[]
}

export interface HomePage extends PhotoPage {
   settings: SiteSettings
   showNavigation: boolean
}

export interface AlbumsPage extends PhotoPage {
   albums: CatalogAlbum[]
}

export interface AlbumPage extends PhotoPage {
   album: CatalogAlbum
   children: CatalogAlbum[]
   breadcrumbs: CatalogAlbum[]
   parent?: CatalogAlbum
}
