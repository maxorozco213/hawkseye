import { readFile, stat } from 'fs/promises'
import { extname, relative } from 'path'
import { IMAGE_CONTENT_TYPES } from '../../lib/imageValidation'
import { logProgress, logScan } from './logging'
import { objectURL } from './photo-metadata'
import type { GeneratedPhoto } from './types'

/** Add the optional site password header to remote storage requests. */
function storageHeaders(headers: Record<string, string> = {}) {
   const password = process.env.SITE_PASSWORD
   return password ? { ...headers, 'X-Portfolio-Password': password } : headers
}

/** Upload changed originals and optionally verify cached remote objects. */
export async function syncOriginals(
   photos: GeneratedPhoto[],
   storageAPIURL: string,
   previousVersions: Record<string, string>,
   imageDirectory: string,
   verifyStoredObjects = false,
   forceUploads: ReadonlySet<string> = new Set()
): Promise<Record<string, string>> {
   const fileVersions: Record<string, string> = {}
   let uploaded = 0
   let unchanged = 0
   let completed = 0
   let nextIndex = 0

   // Process uploads from a shared queue with bounded concurrency.
   const syncNext = async () => {
      while (nextIndex < photos.length) {
         const photo = photos[nextIndex++]
         const details = await stat(photo.sourcePath)
         const relativePath = photo.storageKey.slice('library/'.length)
         const version = `${details.size}:${details.mtimeMs}`
         fileVersions[relativePath] = version

         const cachedVersionMatches = previousVersions[relativePath] === version
         const forceUpload = forceUploads.has(photo.storageKey)
         if (cachedVersionMatches && !verifyStoredObjects && !forceUpload) {
            unchanged += 1
            completed += 1
            logProgress(
               'Synchronizing originals',
               completed,
               photos.length,
               `${relative(imageDirectory, photo.sourcePath)} (cached)`
            )
            continue
         }

         const endpoint = objectURL(storageAPIURL, photo.storageKey)
         if (
            !forceUpload &&
            (cachedVersionMatches ||
               previousVersions[relativePath] === undefined)
         ) {
            const headResponse = await fetch(endpoint, {
               method: 'HEAD',
               headers: storageHeaders(),
            })
            const storedSize = Number(
               headResponse.headers.get('content-length')
            )
            if (headResponse.ok && storedSize === details.size) {
               unchanged += 1
               completed += 1
               logProgress(
                  'Synchronizing originals',
                  completed,
                  photos.length,
                  `${relative(imageDirectory, photo.sourcePath)} (recovered)`
               )
               continue
            }
         }

         const contents = await readFile(photo.sourcePath)
         const contentType =
            IMAGE_CONTENT_TYPES[extname(photo.sourcePath).toLowerCase()]
         const response = await fetch(endpoint, {
            method: 'PUT',
            headers: storageHeaders({ 'Content-Type': contentType }),
            body: contents,
         })
         if (!response.ok) {
            throw new Error(
               `Garage sync failed for ${relativePath}: ${response.status} ${await response.text()}`
            )
         }
         uploaded += 1
         completed += 1
         logProgress(
            'Synchronizing originals',
            completed,
            photos.length,
            `${relative(imageDirectory, photo.sourcePath)} (uploaded)`
         )
      }
   }

   await Promise.all(
      Array.from({ length: Math.min(2, photos.length) }, syncNext)
   )
   logScan(
      `✓ Garage originals synchronized (${uploaded} uploaded, ${unchanged} unchanged)`
   )
   return fileVersions
}

/** Replace the remote searchable photo and album catalog for this scan. */
export async function indexPhotoCatalog(
   photos: GeneratedPhoto[],
   storageAPIURL: string
) {
   const indexedPhotos = await Promise.all(
      photos.map(async (photo) => {
         const details = await stat(photo.sourcePath)
         const metadata = Object.fromEntries(
            Object.entries(photo.metadata).map(([key, value]) => [
               key,
               Array.isArray(value) ? value : [value],
            ])
         )
         return {
            key: photo.storageKey,
            title: photo.title,
            alt: photo.alt,
            capturedAt: photo.date,
            location: photo.location,
            contentType:
               IMAGE_CONTENT_TYPES[extname(photo.sourcePath).toLowerCase()],
            size: details.size,
            featured: photo.featured,
            tags: photo.tags,
            albums: photo.albums,
            metadata,
         }
      })
   )
   const albums = Array.from(
      new Map(
         photos.flatMap((photo) =>
            photo.albumRefs.map(
               (album) =>
                  [
                     album.id,
                     {
                        path: album.id,
                        title: album.title,
                        parent: album.parent,
                     },
                  ] as const
            )
         )
      ).values()
   )
   const response = await fetch(
      `${storageAPIURL.replace(/\/$/, '')}/v1/photos/index`,
      {
         method: 'PUT',
         headers: storageHeaders({ 'Content-Type': 'application/json' }),
         body: JSON.stringify({ photos: indexedPhotos, albums }),
      }
   )
   if (!response.ok) {
      throw new Error(
         `Photo catalog indexing failed: ${response.status} ${await response.text()}`
      )
   }
   const result = (await response.json()) as { removedKeys?: unknown }
   const removedKeys = Array.isArray(result.removedKeys)
      ? result.removedKeys.filter(
           (key): key is string => typeof key === 'string' && key.length > 0
        )
      : []
   logScan(
      `✓ Reconciled ${photos.length} photo(s) in Postgres (${removedKeys.length} removed)`
   )
   return removedKeys
}

/** Delete originals that are no longer present in the authoritative library. */
export async function deleteOriginals(
   storageKeys: string[],
   storageAPIURL: string
) {
   const uniqueKeys = [...new Set(storageKeys)].sort()
   let completed = 0
   let nextIndex = 0

   const deleteNext = async () => {
      while (nextIndex < uniqueKeys.length) {
         const key = uniqueKeys[nextIndex++]
         const response = await fetch(objectURL(storageAPIURL, key), {
            method: 'DELETE',
            headers: storageHeaders(),
         })
         if (!response.ok && response.status !== 404) {
            throw new Error(
               `Garage deletion failed for ${key}: ${response.status} ${await response.text()}`
            )
         }
         completed += 1
         logProgress(
            'Deleting stale originals',
            completed,
            uniqueKeys.length,
            key
         )
      }
   }

   await Promise.all(
      Array.from({ length: Math.min(4, uniqueKeys.length) }, deleteNext)
   )
   if (uniqueKeys.length > 0) {
      logScan(`✓ Deleted ${uniqueKeys.length} stale Garage original(s)`)
   }
}
