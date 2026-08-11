import { config } from 'dotenv'
import { existsSync } from 'fs'
import { mkdir, rm, stat, writeFile } from 'fs/promises'
import { dirname, join, relative } from 'path'
import { fileURLToPath } from 'url'
import { validateImageFiles } from '../../lib/imageValidation'
import {
   buildAssetManifest,
   calculateAssetCacheKeys,
   photoLibraryFingerprint,
   readScanManifest,
   resolveCachedAssets,
   scanImages,
} from './cache'
import { THUMBNAIL_CACHE_VERSION } from './constants'
import {
   ensureFeaturedMetadata,
   writeAlbums,
   writePhotos,
} from './generated-content'
import { logProgress, logScan } from './logging'
import { buildPhoto, photoID, portableRelativePath } from './photo-metadata'
import {
   deleteOriginals,
   indexPhotoCatalog,
   syncOriginals,
} from './remote-library'
import type { ScanManifest } from './types'

const moduleDirectory = dirname(fileURLToPath(import.meta.url))

export interface ImageScanOptions {
   /** Override the Astro frontend root (useful for isolated integration tests). */
   frontendRoot?: string
   /** Provide an explicit environment without loading the project .env file. */
   environment?: NodeJS.ProcessEnv
}

/** Persist the completed scan state used by future cache checks. */
async function writeManifest(path: string, manifest: ScanManifest) {
   await writeFile(path, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
}

/** Recover prior storage keys so failed Garage deletions remain retryable. */
function previousStorageKeys(scan: ScanManifest | null) {
   const keys = new Set(
      Object.values(scan?.assets ?? {}).map((asset) => asset.storageKey)
   )
   for (const relativePath of Object.keys(scan?.fileVersions ?? {})) {
      keys.add(`library/${relativePath}`)
   }
   return keys
}

/** Execute discovery, caching, generation, remote sync, and indexing. */
export async function runImageScan(options: ImageScanOptions = {}) {
   const frontendRoot =
      options.frontendRoot ?? join(moduleDirectory, '../../..')
   if (!options.environment) {
      config({ path: join(frontendRoot, '.env'), quiet: true })
   }
   const environment = options.environment ?? process.env

   logScan('Starting photo library scan')

   if (environment.SKIP_SCAN === 'true' || environment.CI === 'true') {
      console.warn('Skipping image scan (SKIP_SCAN=true or CI detected)')
      return
   }

   const imageDirectory = environment.IMAGE_DIRECTORY?.trim()
   if (!imageDirectory) {
      console.warn(
         'IMAGE_DIRECTORY is not set. Skipping image scan. Set it in frontend/.env to enable static photos.'
      )
      return
   }
   if (!existsSync(imageDirectory)) {
      throw new Error(`Image directory does not exist: ${imageDirectory}`)
   }

   const contentDirectory = join(frontendRoot, 'src', 'content')
   const storageAPIURL = environment.PHOTO_STORAGE_API_URL?.trim()
   const forceScan = environment.FORCE_SCAN === 'true'
   const verifyStorage =
      Boolean(storageAPIURL) && environment.VERIFY_STORAGE === 'true'
   const publicAPIBaseURL = environment.PUBLIC_API_BASE_URL?.trim() || '/api'
   const manifestPath = join(contentDirectory, '.photo-library-scan.json')

   logScan(`Source: ${imageDirectory}`)
   logScan(`Generated content: ${contentDirectory}`)
   logScan(
      storageAPIURL
         ? `Original storage sync: ${storageAPIURL}`
         : 'Original storage sync: disabled (PHOTO_STORAGE_API_URL is not set)'
   )

   logScan('Discovering supported image files...')
   const sourceImages = await scanImages(
      imageDirectory,
      (directory, progress) => {
         if (progress.directories === 1 || progress.directories % 25 === 0) {
            logScan(
               `Discovering files: ${progress.directories} director${progress.directories === 1 ? 'y' : 'ies'} checked, ${progress.images} image(s) found — ${relative(imageDirectory, directory) || '.'}`
            )
         }
      }
   )
   logScan(`✓ Discovered ${sourceImages.length} supported image file(s)`)

   logScan('Calculating library fingerprint...')
   const fingerprintResult = await photoLibraryFingerprint(
      imageDirectory,
      sourceImages,
      storageAPIURL ? `${publicAPIBaseURL}\0${storageAPIURL}` : '',
      storageAPIURL ? publicAPIBaseURL : '',
      (completed, total, sourcePath) => {
         logProgress(
            'Fingerprinting files',
            completed,
            total,
            relative(imageDirectory, sourcePath)
         )
      }
   )
   const { fingerprint, photoVersions, sourceVersions, sourceFileVersions } =
      fingerprintResult
   logScan(`✓ Fingerprint: ${fingerprint.slice(0, 12)}`)

   const cachedScan = await readScanManifest(manifestPath)
   const generatedContentExists =
      existsSync(join(contentDirectory, 'photos')) &&
      existsSync(join(contentDirectory, 'albums')) &&
      existsSync(join(contentDirectory, 'featured', 'index.md')) &&
      !existsSync(join(contentDirectory, 'albums', 'index.md'))
   const cacheMatches =
      generatedContentExists && cachedScan?.fingerprint === fingerprint
   const cacheHasStorageState =
      !storageAPIURL || cachedScan?.fileVersions !== undefined
   const assetCacheReady =
      cachedScan?.assets !== undefined && cachedScan.assetKeys !== undefined

   if (
      !forceScan &&
      !verifyStorage &&
      cacheMatches &&
      cacheHasStorageState &&
      assetCacheReady &&
      cachedScan
   ) {
      logScan(
         `✓ Cache hit: ${cachedScan.photoCount} photo(s) and ${cachedScan.albumCount} album(s) are unchanged`
      )
      logScan('Skipping validation, metadata, storage sync, and thumbnail work')
      logScan('Scan complete')
      return
   }

   if (forceScan) {
      logScan('Cache bypassed (FORCE_SCAN=true)')
   } else if (verifyStorage) {
      logScan('Cache bypassed for Garage storage verification')
   } else if (!cachedScan) {
      logScan('Cache miss: no previous scan manifest')
   } else if (!generatedContentExists) {
      logScan('Cache miss: generated content is incomplete')
   } else if (!cacheMatches) {
      logScan('Cache miss: the source library or scanner changed')
   } else if (!assetCacheReady) {
      logScan('Cache upgrade: creating move-safe image identities')
   } else {
      logScan('Cache refresh: storage synchronization state is missing')
   }

   const assetKeys: Record<string, string> = {}
   const imagesNeedingAssetKeys = sourceImages.filter((sourcePath) => {
      const relativePath = portableRelativePath(imageDirectory, sourcePath)
      const cachedAssetKey = cachedScan?.assetKeys?.[relativePath]
      if (
         cachedAssetKey &&
         cachedScan?.sourceVersions?.[relativePath] ===
            sourceVersions[relativePath]
      ) {
         assetKeys[relativePath] = cachedAssetKey
         return false
      }
      return true
   })
   if (imagesNeedingAssetKeys.length > 0) {
      logScan(
         `Calculating path-independent identities for ${imagesNeedingAssetKeys.length} image(s)...`
      )
      Object.assign(
         assetKeys,
         await calculateAssetCacheKeys(imagesNeedingAssetKeys, imageDirectory)
      )
   }
   const cachedAssets = resolveCachedAssets(
      sourceImages,
      imageDirectory,
      assetKeys,
      sourceFileVersions,
      cachedScan
   )
   if (cachedAssets.size > 0) {
      logScan(`Matched ${cachedAssets.size} image(s) to persistent asset cache`)
   }

   const thumbnailCacheCompatible =
      cachedScan?.thumbnailVersion === undefined ||
      cachedScan.thumbnailVersion === THUMBNAIL_CACHE_VERSION
   const sourceImagesToProcess =
      forceScan || !thumbnailCacheCompatible
         ? sourceImages
         : (
              await Promise.all(
                 sourceImages.map(async (sourcePath) => {
                    const relativePath = portableRelativePath(
                       imageDirectory,
                       sourcePath
                    )
                    const resolvedPhotoID =
                       cachedAssets.get(sourcePath)?.id ??
                       photoID(relative(imageDirectory, sourcePath))
                    const thumbnailPath = join(
                       contentDirectory,
                       'photos',
                       resolvedPhotoID,
                       'image.webp'
                    )
                    if (!existsSync(thumbnailPath)) return sourcePath

                    const cachedSourceVersion =
                       cachedScan?.sourceVersions?.[relativePath]
                    if (cachedSourceVersion !== undefined) {
                       return cachedSourceVersion ===
                          sourceVersions[relativePath]
                          ? null
                          : sourcePath
                    }
                    if (cachedAssets.has(sourcePath)) return null

                    const [sourceDetails, thumbnailDetails] = await Promise.all(
                       [stat(sourcePath), stat(thumbnailPath)]
                    )
                    return thumbnailDetails.mtimeMs >= sourceDetails.mtimeMs
                       ? null
                       : sourcePath
                 })
              )
           ).filter((sourcePath): sourcePath is string => sourcePath !== null)
   const reusedPhotoCount = sourceImages.length - sourceImagesToProcess.length
   logScan(
      `Photo workset: ${sourceImagesToProcess.length} to process, ${reusedPhotoCount} cached`
   )
   if (sourceImagesToProcess.length > 0) {
      logScan('Validating changed image headers and pixel data...')
      await validateImageFiles(
         sourceImagesToProcess,
         4,
         (completed, total, sourcePath) => {
            logProgress(
               'Validating images',
               completed,
               total,
               relative(imageDirectory, sourcePath)
            )
         }
      )
      logScan(
         `✓ Validated ${sourceImagesToProcess.length} changed image file(s)`
      )
   }

   logScan('Reading sidecars and building photo metadata...')
   let metadataCompleted = 0
   const discoveredPhotos = await Promise.all(
      sourceImages.map(async (sourcePath) => {
         const photo = await buildPhoto(
            imageDirectory,
            sourcePath,
            storageAPIURL ? publicAPIBaseURL : undefined,
            cachedAssets.get(sourcePath)
         )
         metadataCompleted += 1
         logProgress(
            'Building metadata',
            metadataCompleted,
            sourceImages.length,
            relative(imageDirectory, sourcePath)
         )
         return photo
      })
   )
   logScan(`✓ Built metadata for ${discoveredPhotos.length} photo(s)`)
   const discoveredAssets = buildAssetManifest(
      discoveredPhotos,
      imageDirectory,
      assetKeys
   )

   if (
      !forceScan &&
      !verifyStorage &&
      cacheMatches &&
      cacheHasStorageState &&
      cachedScan
   ) {
      await writeManifest(manifestPath, {
         ...cachedScan,
         photoVersions,
         sourceVersions,
         thumbnailVersion: THUMBNAIL_CACHE_VERSION,
         assets: discoveredAssets,
         assetKeys,
      })
      logScan(
         `✓ Move-safe cache recorded for ${Object.keys(discoveredAssets).length} image(s)`
      )
      logScan('Scan complete')
      return
   }

   const sourcePathsToProcess = new Set(sourceImagesToProcess)
   const photoIDsToWrite = new Set(
      discoveredPhotos
         .filter((photo) => sourcePathsToProcess.has(photo.sourcePath))
         .map((photo) => photo.id)
   )
   const canReuseStoredVersions =
      !forceScan &&
      (!cachedScan?.storageTarget || cachedScan.storageTarget === storageAPIURL)
   const forcedOriginalKeys = new Set(
      discoveredPhotos
         .filter((photo) => {
            const sourceRelativePath = portableRelativePath(
               imageDirectory,
               photo.sourcePath
            )
            const storageRelativePath = photo.storageKey.slice(
               'library/'.length
            )
            if (cachedScan?.fileVersions?.[storageRelativePath] === undefined) {
               return false
            }
            const cachedSourceVersion =
               cachedScan.sourceVersions?.[sourceRelativePath]
            if (cachedSourceVersion !== undefined) {
               return cachedSourceVersion !== sourceVersions[sourceRelativePath]
            }
            return (
               cachedScan.assets?.[assetKeys[sourceRelativePath]]
                  ?.storageKey !== photo.storageKey
            )
         })
         .map((photo) => photo.storageKey)
   )
   const fileVersions = storageAPIURL
      ? await syncOriginals(
           discoveredPhotos,
           storageAPIURL,
           canReuseStoredVersions ? (cachedScan?.fileVersions ?? {}) : {},
           imageDirectory,
           verifyStorage,
           forcedOriginalKeys
        )
      : {}

   if (storageAPIURL) {
      logScan('Updating the searchable photo catalog...')
      const removedCatalogKeys = await indexPhotoCatalog(
         discoveredPhotos,
         storageAPIURL
      )
      const currentStorageKeys = new Set(
         discoveredPhotos.map((photo) => photo.storageKey)
      )
      const removedCatalogKeySet = new Set(removedCatalogKeys)
      const removedCachedKeys = [...previousStorageKeys(cachedScan)].filter(
         (key) => !currentStorageKeys.has(key) && !removedCatalogKeySet.has(key)
      )
      await deleteOriginals(removedCachedKeys, storageAPIURL)
   }

   if (
      !forceScan &&
      generatedContentExists &&
      cachedScan?.fingerprint === fingerprint
   ) {
      if (storageAPIURL && !cachedScan.fileVersions) {
         await writeManifest(manifestPath, {
            ...cachedScan,
            fileVersions,
            photoVersions,
            sourceVersions,
            storageTarget: storageAPIURL,
            thumbnailVersion: THUMBNAIL_CACHE_VERSION,
            assets: discoveredAssets,
            assetKeys,
         })
      }
      logScan(
         `✓ Storage state refreshed; keeping cached content for ${cachedScan.photoCount} photo(s) and ${cachedScan.albumCount} album(s)`
      )
      logScan('Scan complete')
      return
   }

   logScan('Library changed; rebuilding generated photo content...')
   await mkdir(contentDirectory, { recursive: true })
   const photos = await writePhotos(
      contentDirectory,
      discoveredPhotos,
      imageDirectory,
      photoIDsToWrite
   )
   logScan(
      `✓ Generated ${photoIDsToWrite.size} thumbnail(s), reused ${reusedPhotoCount}, and refreshed ${photos.length} photo record(s)`
   )
   logScan('Updating generated album entries...')
   await writeAlbums(contentDirectory, photos)
   await ensureFeaturedMetadata(contentDirectory)
   logScan('✓ Album and featured metadata updated')

   if (photos.length !== discoveredPhotos.length) {
      console.warn(
         `${discoveredPhotos.length - photos.length} changing photo(s) were omitted. Run the scan again after file transfers finish.`
      )
   }

   // Invalidate Astro's content index without deleting its expensive optimized
   // image cache. Image hashes safely invalidate only changed source files.
   logScan("Invalidating Astro's generated content index...")
   await Promise.all([
      rm(join(frontendRoot, '.astro'), { recursive: true, force: true }),
      rm(join(frontendRoot, 'node_modules', '.astro', 'data-store.json'), {
         force: true,
      }),
      rm(join(frontendRoot, 'node_modules', '.astro', 'data-store.json.lock'), {
         force: true,
      }),
   ])
   logScan('✓ Astro content index invalidated')

   const albumCount = new Set(photos.flatMap((photo) => photo.albums)).size
   if (photos.length === discoveredPhotos.length) {
      const finalFingerprintResult = await photoLibraryFingerprint(
         imageDirectory,
         sourceImages,
         storageAPIURL ? `${publicAPIBaseURL}\0${storageAPIURL}` : '',
         storageAPIURL ? publicAPIBaseURL : '',
         (completed, total, sourcePath) => {
            logProgress(
               'Verifying final fingerprint',
               completed,
               total,
               relative(imageDirectory, sourcePath)
            )
         }
      )
      if (finalFingerprintResult.fingerprint === fingerprint) {
         await writeManifest(manifestPath, {
            fingerprint,
            photoCount: photos.length,
            albumCount,
            fileVersions,
            photoVersions: finalFingerprintResult.photoVersions,
            sourceVersions: finalFingerprintResult.sourceVersions,
            storageTarget: storageAPIURL,
            thumbnailVersion: THUMBNAIL_CACHE_VERSION,
            assets: buildAssetManifest(photos, imageDirectory, assetKeys),
            assetKeys,
         })
      }
   }

   logScan(
      `✓ Indexed ${photos.length} photo(s), ${albumCount} album tag(s), and ${photos.filter((photo) => photo.featured).length} featured photo(s)`
   )
   logScan('Scan complete')
}
