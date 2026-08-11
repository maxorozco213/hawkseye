import { createHash } from 'crypto'
import { existsSync } from 'fs'
import { open, readFile, readdir, stat } from 'fs/promises'
import { basename, dirname, extname, join, relative, sep } from 'path'
import { fileURLToPath } from 'url'
import { IMAGE_EXTENSIONS } from '../../lib/imageValidation'
import { logProgress } from './logging'
import {
   photoID,
   portableRelativePath,
   sidecarCandidates,
} from './photo-metadata'
import type {
   CachedAsset,
   GeneratedPhoto,
   ImageDiscoveryProgress,
   PhotoLibraryFingerprint,
   ScanManifest,
} from './types'

/** Recursively collect supported, non-hidden image files in sorted order. */
export async function scanImages(
   directory: string,
   onProgress?: (directory: string, progress: ImageDiscoveryProgress) => void,
   progress: ImageDiscoveryProgress = { directories: 0, images: 0 }
): Promise<string[]> {
   progress.directories += 1
   onProgress?.(directory, progress)
   const entries = await readdir(directory, { withFileTypes: true })
   const images: string[] = []

   for (const entry of entries) {
      if (entry.name.startsWith('.')) continue

      const fullPath = join(directory, entry.name)
      if (entry.isDirectory()) {
         images.push(...(await scanImages(fullPath, onProgress, progress)))
      } else if (
         entry.isFile() &&
         IMAGE_EXTENSIONS.has(extname(entry.name).toLowerCase())
      ) {
         images.push(fullPath)
         progress.images += 1
      }
   }

   return images.sort((left, right) => left.localeCompare(right))
}

/** Hash scanner sources and generation settings to invalidate stale caches. */
async function scannerVersion(generatedPhotoConfiguration: string) {
   const scannerDirectory = dirname(fileURLToPath(import.meta.url))
   const scannerSources = (await readdir(scannerDirectory, {
      withFileTypes: true,
   }))
      .filter(
         (entry) =>
            entry.isFile() &&
            entry.name.endsWith('.ts') &&
            !entry.name.includes('.test.')
      )
      .map((entry) => join(scannerDirectory, entry.name))
      .sort()
   const sourceFiles = [
      ...scannerSources,
      join(scannerDirectory, '../scan-images.ts'),
      join(scannerDirectory, '../../lib/imageValidation.ts'),
   ]
   const hash = createHash('sha256')
   for (const sourceFile of sourceFiles) hash.update(await readFile(sourceFile))
   return hash.update(generatedPhotoConfiguration).digest('hex')
}

/** Build library and per-photo fingerprints from files and sidecars. */
export async function photoLibraryFingerprint(
   imageDirectory: string,
   sourceImages: string[],
   scannerConfiguration: string,
   generatedPhotoConfiguration: string,
   onProgress?: (completed: number, total: number, sourcePath: string) => void
): Promise<PhotoLibraryFingerprint> {
   const fingerprint = createHash('sha256')
   const version = await scannerVersion(generatedPhotoConfiguration)
   const photoVersions: Record<string, string> = {}
   const sourceVersions: Record<string, string> = {}
   const sourceFileVersions: Record<string, string> = {}
   fingerprint.update(version)
   fingerprint.update(scannerConfiguration)

   for (const [index, sourcePath] of sourceImages.entries()) {
      const details = await stat(sourcePath)
      const relativePath = portableRelativePath(imageDirectory, sourcePath)
      const photoFingerprint = createHash('sha256')
      const sourceIdentity = JSON.stringify([
         relativePath,
         details.size,
         details.mtimeMs,
         details.ctimeMs,
      ])
      fingerprint.update(sourceIdentity)
      photoFingerprint.update(version)
      photoFingerprint.update(sourceIdentity)
      sourceVersions[relativePath] = createHash('sha256')
         .update(sourceIdentity)
         .digest('hex')
      sourceFileVersions[relativePath] = `${details.size}:${details.mtimeMs}`

      for (const sidecarPath of sidecarCandidates(sourcePath)) {
         if (!existsSync(sidecarPath)) continue
         const sidecarRelativePath = portableRelativePath(
            imageDirectory,
            sidecarPath
         )
         const sidecarContents = await readFile(sidecarPath)
         fingerprint.update(sidecarRelativePath)
         fingerprint.update(sidecarContents)
         photoFingerprint.update(sidecarRelativePath)
         photoFingerprint.update(sidecarContents)
      }

      photoVersions[relativePath] = photoFingerprint.digest('hex')
      onProgress?.(index + 1, sourceImages.length, sourcePath)
   }

   return {
      fingerprint: fingerprint.digest('hex'),
      photoVersions,
      sourceVersions,
      sourceFileVersions,
   }
}

/** Read a prior scan manifest, treating missing or invalid files as no cache. */
export async function readScanManifest(
   path: string
): Promise<ScanManifest | null> {
   if (!existsSync(path)) return null

   try {
      return JSON.parse(await readFile(path, 'utf8')) as ScanManifest
   } catch {
      return null
   }
}

/** Create a path-independent identity from file size and edge samples. */
async function assetCacheKey(sourcePath: string): Promise<string> {
   const details = await stat(sourcePath)
   const sampleSize = Math.min(64 * 1024, details.size)
   const firstSample = Buffer.alloc(sampleSize)
   const lastSample = Buffer.alloc(sampleSize)
   const file = await open(sourcePath, 'r')

   try {
      const firstRead = await file.read(firstSample, 0, sampleSize, 0)
      const lastPosition = Math.max(0, details.size - sampleSize)
      const lastRead = await file.read(lastSample, 0, sampleSize, lastPosition)
      return createHash('sha256')
         .update(String(details.size))
         .update(firstSample.subarray(0, firstRead.bytesRead))
         .update(lastSample.subarray(0, lastRead.bytesRead))
         .digest('hex')
   } finally {
      await file.close()
   }
}

/** Calculate move-safe identities concurrently for source images. */
export async function calculateAssetCacheKeys(
   sourceImages: string[],
   imageDirectory: string
): Promise<Record<string, string>> {
   const assetKeys: Record<string, string> = {}
   let nextIndex = 0
   let completed = 0

   // Process a slice of the work queue while respecting the concurrency cap.
   const calculateNext = async () => {
      while (nextIndex < sourceImages.length) {
         const sourcePath = sourceImages[nextIndex++]
         assetKeys[portableRelativePath(imageDirectory, sourcePath)] =
            await assetCacheKey(sourcePath)
         completed += 1
         logProgress(
            'Identifying moved images',
            completed,
            sourceImages.length,
            relative(imageDirectory, sourcePath)
         )
      }
   }

   await Promise.all(
      Array.from({ length: Math.min(4, sourceImages.length) }, calculateNext)
   )
   return assetKeys
}

/** Build the legacy filename/version key used by older manifests. */
function legacyAssetKey(relativePath: string, version: string) {
   return `${basename(relativePath).toLowerCase()}\0${version}`
}

/** Match current files to cached IDs and storage keys, including moves. */
export function resolveCachedAssets(
   sourceImages: string[],
   imageDirectory: string,
   assetKeys: Record<string, string>,
   sourceFileVersions: Record<string, string>,
   cachedScan: ScanManifest | null
): Map<string, CachedAsset> {
   const legacyAssets = new Map<string, CachedAsset | null>()
   for (const [oldRelativePath, version] of Object.entries(
      cachedScan?.fileVersions ?? {}
   )) {
      const key = legacyAssetKey(oldRelativePath, version)
      const asset = {
         id: photoID(oldRelativePath.split('/').join(sep)),
         storageKey: `library/${oldRelativePath}`,
      }
      legacyAssets.set(key, legacyAssets.has(key) ? null : asset)
   }

   const assignments = new Map<string, CachedAsset>()
   const usedAssetIDs = new Set<string>()
   for (const sourcePath of sourceImages) {
      const relativePath = portableRelativePath(imageDirectory, sourcePath)
      const directAsset = cachedScan?.assets?.[assetKeys[relativePath]]
      const legacyAsset = legacyAssets.get(
         legacyAssetKey(relativePath, sourceFileVersions[relativePath])
      )
      const asset = directAsset ?? legacyAsset ?? undefined
      if (!asset || usedAssetIDs.has(asset.id)) continue
      assignments.set(sourcePath, asset)
      usedAssetIDs.add(asset.id)
   }
   return assignments
}

/** Persist the unique content-identity-to-asset mapping for the next scan. */
export function buildAssetManifest(
   photos: GeneratedPhoto[],
   imageDirectory: string,
   assetKeys: Record<string, string>
): Record<string, CachedAsset> {
   const assets: Record<string, CachedAsset> = {}
   const duplicateKeys = new Set<string>()

   for (const photo of photos) {
      const relativePath = portableRelativePath(
         imageDirectory,
         photo.sourcePath
      )
      const key = assetKeys[relativePath]
      if (duplicateKeys.has(key)) continue
      if (assets[key]) {
         delete assets[key]
         duplicateKeys.add(key)
         continue
      }
      assets[key] = { id: photo.id, storageKey: photo.storageKey }
   }
   return assets
}
