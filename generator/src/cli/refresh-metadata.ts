import { appendFile, mkdir, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import sharp from 'sharp'
import { extractPhotoMetadata, metadataExtractionVersion } from '../library/exif.js'
import { metadataValues, readSidecar, sourceFingerprint } from '../library/scanner.js'
import { pathIsExcluded } from '../library/exclusions.js'
import { BackendClient } from '../publishing/backend-client.js'
import { configFromEnvironment } from '../publishing/generator.js'
import { createLogger, errorFields } from '../shared/logger.js'
import type { GeneratorConfig } from '../shared/types.js'

export async function refreshMetadata(config: GeneratorConfig, client: Pick<BackendClient, 'catalog' | 'withPublicationLease' | 'updatePhotoMetadata'> = new BackendClient(config)) {
  const logger = createLogger(config.logLevel)
  const root = await realpath(config.imageDirectory)
  const excluded = new Set(config.excludedDirectories ?? [])
  await mkdir(config.stateDirectory, { recursive: true })
  const journal = join(config.stateDirectory, 'metadata-refresh-before.jsonl')
  let updated = 0, completed = 0, skipped = 0, failed = 0
  await client.withPublicationLease(async () => {
    const photos = await client.catalog()
    for (const photo of photos) {
      const sourcePath = photo.sourcePath
      if (!sourcePath || pathIsExcluded(sourcePath, excluded)) { skipped++; continue }
      if (photo.metadata?.metadataExtractionVersion?.[0] === metadataExtractionVersion) { completed++; continue }
      try {
        if (isAbsolute(sourcePath) || sourcePath.includes('\\') || sourcePath.split('/').some(p => !p || p === '.' || p === '..')) {
          throw new Error('invalid catalog source path')
        }
        const path = await realpath(join(root, sourcePath))
        const rel = relative(root, path)
        if (isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`)) throw new Error('source escapes photo root')
        const sidecar = await readSidecar(root, path)
        const fingerprint = await sourceFingerprint(path, sidecar)
        if (!photo.fingerprint || fingerprint !== photo.fingerprint) {
          throw new Error('local source differs from production; publish it normally before refreshing metadata')
        }
        const image = await sharp(path).metadata()
        const extracted = await extractPhotoMetadata(image.exif)
        if (extracted.metadata.exifStatus) throw new Error('EXIF could not be parsed')
        let capturedAt = sidecar.date?.trim() || extracted.date
        if (capturedAt) {
          // Sidecar dates without offsets use the same explicit wall-clock convention.
          const value = /^\d{4}-\d{2}-\d{2}$/.test(capturedAt) ? `${capturedAt}T00:00:00Z`
            : /(?:Z|[+-]\d{2}:\d{2})$/i.test(capturedAt) ? capturedAt : `${capturedAt}Z`
          capturedAt = new Date(value).toISOString()
        }
        const metadata = { ...extracted.metadata, ...metadataValues(sidecar),
          ...(sidecar.date?.trim() ? { captureDateSource: ['sidecar'], captureTimezone: ['sidecar'] } : {}),
          metadataExtractionVersion: [metadataExtractionVersion] }
        // Append before mutation. A crash may create duplicate before-images, but
        // never a successful update without a recoverable original record.
        await appendFile(journal, JSON.stringify({ backendURL: config.backendURL, sourcePath, fingerprint,
          capturedAt: photo.capturedAt ?? '', metadata: photo.metadata ?? {}, recordedAt: new Date().toISOString() }) + '\n', { mode: 0o600 })
        await client.updatePhotoMetadata({ sourcePath, fingerprint, capturedAt, metadata })
        updated++
        logger.info('metadata-refreshed', { sourcePath, capturedAt, fields: Object.keys(metadata).length })
      } catch (error) {
        failed++
        logger.error('metadata-refresh-photo-failed', { sourcePath, ...errorFields(error) })
      }
    }
  })
  logger.info('metadata-refresh-complete', { updated, completed, skipped, failed, journal })
  if (failed) throw new Error(`${failed} photos could not be refreshed; completed photos will be skipped on retry`)
  return { updated, completed, skipped }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void refreshMetadata(configFromEnvironment()).catch(error => {
    createLogger().error('metadata-refresh-fatal', errorFields(error))
    process.exitCode = 1
  })
}
