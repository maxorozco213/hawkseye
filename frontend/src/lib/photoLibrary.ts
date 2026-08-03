import { getImage } from 'astro:assets'
import type { CollectionEntry } from 'astro:content'
import type { GalleryImage } from '../components/gallery/Gallery'

const MAX_LIGHTBOX_DIMENSION = 2560

const photoModules: Record<string, { default: ImageMetadata }> =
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

         try {
            let fullImageSrc = photo.data.fullImage
            if (!fullImageSrc) {
               const lightboxSize = image.width >= image.height
                  ? { width: Math.min(image.width, MAX_LIGHTBOX_DIMENSION) }
                  : { height: Math.min(image.height, MAX_LIGHTBOX_DIMENSION) }
               const fullImage = await getImage({
                  src: image,
                  ...lightboxSize,
                  format: 'webp',
                  quality: 82,
               })
               fullImageSrc = fullImage.src
            }
            const thumbImage = await getImage({
               src: image,
               width: 800,
               format: 'webp',
               quality: 80,
            })
            const widths = [320, 640, 800]
            const sourceSet = await Promise.all(
               widths.map(async (width) => {
                  const resized = await getImage({
                     src: image,
                     width,
                     format: 'webp',
                     quality: 80,
                  })
                  return `${resized.src} ${width}w`
               })
            )

            const galleryImage: GalleryImage = {
               key: photo.data.storageKey,
               src: fullImageSrc,
               thumbSrc: thumbImage.src,
               alt: photo.data.alt,
               title: photo.data.title,
               width: thumbImage.attributes.width as number,
               height: thumbImage.attributes.height as number,
               srcSet: sourceSet.join(', '),
               sizes: '(max-width: 639px) 100vw, (max-width: 1023px) 50vw, (max-width: 1279px) 33vw, (max-width: 1599px) 25vw, 20vw',
               tags: photo.data.tags,
               albums: photo.data.albums,
               location: photo.data.location,
               date: photo.data.date?.toISOString().slice(0, 10),
               type: photo.data.type,
               metadata: photo.data.metadata,
            }
            return galleryImage
         } catch (error) {
            console.warn(`Skipping photo "${photo.id}":`, error)
            return null
         }
      })
   )

   return images.filter((image): image is GalleryImage => image !== null)
}
