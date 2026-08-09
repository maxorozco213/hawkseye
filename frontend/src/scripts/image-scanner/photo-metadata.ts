import { createHash } from 'crypto'
import { existsSync } from 'fs'
import { readFile } from 'fs/promises'
import { basename, dirname, extname, join, relative, sep } from 'path'
import type {
   CachedAsset,
   GeneratedAlbum,
   GeneratedPhoto,
   MetadataValue,
   PhotoSidecar,
} from './types'

const KNOWN_PHOTO_FIELDS = new Set([
   'title',
   'alt',
   'date',
   'location',
   'type',
   'tags',
   'albums',
   'featured',
   'metadata',
])

/** Return the supported sidecar naming variants for an image. */
export function sidecarCandidates(imagePath: string): string[] {
   const extension = extname(imagePath)
   return [
      `${imagePath}.json`,
      join(dirname(imagePath), `${basename(imagePath, extension)}.json`),
   ]
}

/** Normalize a relative path to stable forward-slash separators. */
export function portableRelativePath(
   imageDirectory: string,
   sourcePath: string
) {
   return relative(imageDirectory, sourcePath).split(sep).join('/')
}

/** Filter, trim, and deduplicate string-list metadata values. */
export function cleanList(values: unknown): string[] {
   if (!Array.isArray(values)) return []
   return Array.from(
      new Set(
         values
            .filter((value): value is string => typeof value === 'string')
            .map((value) => value.trim())
            .filter(Boolean)
      )
   )
}

/** Convert a label or path component into a URL-safe slug. */
function slugify(value: string): string {
   return (
      value
         .trim()
         .toLowerCase()
         .replace(/[^a-z0-9]+/g, '-')
         .replace(/^-+|-+$/g, '') || 'untitled'
   )
}

/** Turn a filename or folder name into a readable title. */
function titleFromName(value: string): string {
   const extension = extname(value)
   const name = extension ? value.slice(0, -extension.length) : value
   return name
      .split(/[-_]+/)
      .filter(Boolean)
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
      .join(' ')
}

/** Create a readable, path-derived ID with a collision-resistant suffix. */
export function photoID(relativePath: string): string {
   const extension = extname(relativePath)
   const pathWithoutExtension = extension
      ? relativePath.slice(0, -extension.length)
      : relativePath
   const readable = slugify(pathWithoutExtension)
   const hash = createHash('sha1')
      .update(relativePath)
      .digest('hex')
      .slice(0, 8)
   return `${readable}-${hash}`
}

/** Build the stable remote object key for a relative library path. */
function storageKey(relativePath: string): string {
   return `library/${relativePath.split(sep).join('/')}`
}

/** Build an encoded API URL for a stored original image. */
export function objectURL(apiBaseURL: string, key: string): string {
   const encodedKey = key.split('/').map(encodeURIComponent).join('/')
   return `${apiBaseURL.replace(/\/$/, '')}/v1/photos/${encodedKey}`
}

/** Convert filesystem album parts into a hierarchical album ID. */
function albumID(pathParts: string[]): string {
   return pathParts.map(slugify).join('/')
}

/** Load the first valid sidecar found beside an image. */
async function readPhotoSidecar(imagePath: string): Promise<PhotoSidecar> {
   for (const candidate of sidecarCandidates(imagePath)) {
      if (!existsSync(candidate)) continue

      try {
         return JSON.parse(await readFile(candidate, 'utf8')) as PhotoSidecar
      } catch (error) {
         throw new Error(
            `Invalid photo metadata ${candidate}: ${String(error)}`
         )
      }
   }

   return {}
}

/** Collect custom sidecar fields into the searchable metadata map. */
function collectMetadata(sidecar: PhotoSidecar): Record<string, MetadataValue> {
   const metadata: Record<string, MetadataValue> = {}

   for (const [key, value] of Object.entries(sidecar.metadata ?? {})) {
      if (typeof value === 'string') metadata[key] = value
      else if (Array.isArray(value)) metadata[key] = cleanList(value)
   }

   for (const [key, value] of Object.entries(sidecar)) {
      if (KNOWN_PHOTO_FIELDS.has(key)) continue
      if (typeof value === 'string' || typeof value === 'number') {
         metadata[key] = String(value)
      } else if (Array.isArray(value)) {
         const list = cleanList(value)
         if (list.length) metadata[key] = list
      }
   }

   return metadata
}

/** Build normalized photo metadata, albums, IDs, and storage URLs. */
export async function buildPhoto(
   imageDirectory: string,
   sourcePath: string,
   publicAPIBaseURL?: string,
   cachedAsset?: CachedAsset
): Promise<GeneratedPhoto> {
   const relativePath = relative(imageDirectory, sourcePath)
   const pathParts = relativePath.split(sep)
   const directoryParts = pathParts.slice(0, -1)
   const isInTopLevelDirectory = directoryParts.length > 0
   const isFeaturedDirectory =
      isInTopLevelDirectory && directoryParts[0] === 'featured'
   const sidecar = await readPhotoSidecar(sourcePath)
   const filesystemAlbums = isFeaturedDirectory
      ? []
      : directoryParts.map((directory, index): GeneratedAlbum => {
           const albumPath = directoryParts.slice(0, index + 1)
           const parentPath = albumPath.slice(0, -1)
           return {
              id: albumID(albumPath),
              title: titleFromName(directory),
              parent: parentPath.length ? albumID(parentPath) : undefined,
              path: albumPath,
              depth: index,
              source: 'filesystem',
           }
        })
   const explicitAlbums = cleanList(sidecar.albums).map(
      (album): GeneratedAlbum => ({
         id: slugify(album),
         title: titleFromName(album),
         path: [album],
         depth: 0,
         source: 'tag',
      })
   )
   const albumRefs = Array.from(
      new Map(
         [...explicitAlbums, ...filesystemAlbums].map((album) => [
            album.id,
            album,
         ])
      ).values()
   )
   const albums = albumRefs.map((album) => album.id)
   const directAlbums = Array.from(
      new Set([
         ...explicitAlbums.map((album) => album.id),
         ...(filesystemAlbums.length
            ? [filesystemAlbums[filesystemAlbums.length - 1].id]
            : []),
      ])
   )
   const fallbackTitle = titleFromName(basename(sourcePath)) || 'Untitled photo'
   const objectKey = cachedAsset?.storageKey ?? storageKey(relativePath)

   return {
      id: cachedAsset?.id ?? photoID(relativePath),
      sourcePath,
      title: sidecar.title?.trim() || fallbackTitle,
      alt: sidecar.alt?.trim() || sidecar.title?.trim() || fallbackTitle,
      date: sidecar.date?.trim() || undefined,
      location: sidecar.location?.trim() || undefined,
      type: sidecar.type?.trim() || undefined,
      tags: cleanList(sidecar.tags),
      albums,
      directAlbums,
      albumRefs,
      featured: sidecar.featured ?? isFeaturedDirectory,
      metadata: collectMetadata(sidecar),
      image: 'image.webp',
      storageKey: objectKey,
      fullImage: publicAPIBaseURL
         ? objectURL(publicAPIBaseURL, objectKey)
         : undefined,
   }
}
