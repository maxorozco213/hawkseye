import type { GalleryImage } from 'components/gallery/Gallery'
import type { CatalogAlbum, CatalogPhoto, PhotoPage } from './portfolioTypes'

export function mediaURL(kind: 'original' | 'thumbnail', key = '') {
   if (!key) return ''
   return `/media/${kind}/${key.split('/').map(encodeURIComponent).join('/')}`
}

export function galleryImage(photo: CatalogPhoto): GalleryImage {
   const originalKey = photo.originalKey || photo.key
   const thumbnailKey = photo.thumbnailKey || originalKey
   return {
      key: photo.key,
      src: photo.url || mediaURL('original', originalKey),
      thumbSrc: photo.thumbnailUrl || mediaURL('thumbnail', thumbnailKey),
      alt: photo.alt,
      title: photo.title,
      width: photo.width,
      height: photo.height,
      tags: photo.tags,
      albums: photo.albums,
      location: photo.location,
      date: photo.capturedAt,
      metadata: photo.metadata,
   }
}

export function albumCoverURL(album: CatalogAlbum) {
   return mediaURL('thumbnail', album.coverKey)
}

export async function fetchNextGalleryPage(nextPageURL: string) {
   const response = await fetch(nextPageURL)
   if (!response.ok) throw new Error(`photo page: ${response.status}`)
   const page = await response.json() as PhotoPage
   return {
      images: page.photos.map(galleryImage),
      nextPageURL: page.nextPage,
   }
}
