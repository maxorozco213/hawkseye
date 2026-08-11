import type { CollectionEntry } from 'astro:content'
import type { GalleryImage } from '../components/gallery/Gallery'

interface StaticImageMetadata {
   src: string
   width: number
   height: number
}

const photoModules: Record<string, { default: StaticImageMetadata }> =
   import.meta.glob(
      '/src/content/photos/**/image.{jpg,jpeg,png,webp,avif,gif}',
      { eager: true }
   )

function sourceImage(photo: CollectionEntry<'photos'>) {
   const photoID = photo.id.replace(/\/index$/, '')
   const expectedPath = `/src/content/photos/${photoID}/${photo.data.image}`
   return photoModules[expectedPath]?.default
}

export async function buildGalleryImages(
   photos: CollectionEntry<'photos'>[]
): Promise<GalleryImage[]> {
   const images = await Promise.all(
      photos.map(async (photo): Promise<GalleryImage | null> => {
         const image = sourceImage(photo)
         if (!image) {
            console.warn(`Photo image not found for content entry "${photo.id}"`)
            return null
         }

         const galleryImage: GalleryImage = {
            key: photo.data.storageKey,
            src: photo.data.fullImage || image.src,
            // The scanner already produced a bounded 1600px WebP. Reuse it
            // directly instead of asking Astro to resize it on every build.
            thumbSrc: image.src,
            alt: photo.data.alt,
            title: photo.data.title,
            width: image.width,
            height: image.height,
            tags: photo.data.tags,
            albums: photo.data.albums,
            location: photo.data.location,
            date: photo.data.date?.toISOString().slice(0, 10),
            type: photo.data.type,
            metadata: photo.data.metadata,
         }
         return galleryImage
      })
   )

   return images.filter((image): image is GalleryImage => image !== null)
}
