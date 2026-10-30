import { stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { pathIsExcluded } from '../library/exclusions.js';
import { selectedPhotoPaths } from '../library/photo-targets.js';
import { BackendClient } from '../publishing/backend-client.js';
import { configFromEnvironment, PhotoGenerator, type DeltaPublishMode } from '../publishing/generator.js';
import { loadProductionManifest } from '../publishing/production-manifest.js';
import { createLogger, errorFields } from '../shared/logger.js';

export function cleanTargets(values: string[]) {
  const targets = [...new Set(values.map((value) => value.trim()).filter(Boolean))]
  if (targets.length === 0) throw new Error('at least one target directory is required')
  for (const target of targets) {
    if (isAbsolute(target) || target.includes('..') || target.includes('\\')) {
      throw new Error(`invalid target directory: ${target}`)
    }
  }
  return targets
}

export function missingCatalogPaths(localPaths: ReadonlySet<string>, catalogPaths: string[]) {
  return catalogPaths.filter((path) => !localPaths.has(path))
}

export function classifyCatalogPaths(
  localPaths: ReadonlySet<string>,
  catalogPaths: string[],
  excludedDirectories: ReadonlySet<string>,
) {
  const missing: string[] = []
  const excluded: string[] = []
  for (const path of missingCatalogPaths(localPaths, catalogPaths)) {
    if (pathIsExcluded(path, excludedDirectories)) excluded.push(path)
    else missing.push(path)
  }
  return { excluded, missing }
}

export function formatUploadedPhotoSummary(sourcePaths: string[]) {
  if (sourcePaths.length === 0) return ['New original uploads: none']

  const uniqueSourcePaths = [...new Set(sourcePaths)].sort((left, right) =>
    left.localeCompare(right),
  )
  const grouped = new Map<string, string[]>()

  for (const sourcePath of uniqueSourcePaths) {
    const separator = sourcePath.lastIndexOf('/')
    const directory = separator < 0 ? '(root)' : sourcePath.slice(0, separator)
    const filename = separator < 0 ? sourcePath : sourcePath.slice(separator + 1)
    grouped.set(directory, [...(grouped.get(directory) ?? []), filename])
  }

  const lines = [`New original uploads (${uniqueSourcePaths.length}):`]
  for (const [directory, filenames] of [...grouped].sort(([left], [right]) => left.localeCompare(right))) {
    lines.push(`  ${directory} (${filenames.length})`)
    for (const filename of filenames) lines.push(`    ${filename}`)
  }

  return lines
}

async function validateLocalTargets(root: string, targets: string[]) {
  for (const target of targets) {
    const details = await stat(join(root, target))
    if (!details.isDirectory()) throw new Error(`target is not a directory: ${target}`)
  }
}

async function main() {
  const targets = cleanTargets(process.argv.slice(2))
  const config = configFromEnvironment()
  const mode = (process.env.GENERATOR_PUBLISH_MODE?.trim() || 'append') as DeltaPublishMode
  if (mode !== 'append' && mode !== 'full' && mode !== 'photos') throw new Error(`invalid GENERATOR_PUBLISH_MODE: ${mode}`)
  const manifest = await loadProductionManifest(config.stateDirectory)
  const logger = createLogger(config.logLevel)
  logger.info('local-publisher-start', {
    imageDirectory: config.imageDirectory,
    stateDirectory: config.stateDirectory,
    backendURL: config.backendURL,
    targetDirectories: targets,
    logLevel: config.logLevel,
  })

  if (mode === 'photos') {
    await selectedPhotoPaths(config.imageDirectory, targets, new Set(config.excludedDirectories ?? []))
  } else {
    await validateLocalTargets(config.imageDirectory, targets)
  }
  const client = new BackendClient(config)
  await client.withPublicationLease(async () => {
    const settings = await client.siteSettings()
    logger.info('local-publisher-settings-preserved', {
      title: settings.title,
      featuredPhotos: settings.photos.length,
    })
    const result = await new PhotoGenerator(config, client).reconcileDelta(targets, mode, manifest, settings)
    for (const line of formatUploadedPhotoSummary(result.uploadedPhotos)) console.log(line)
    logger.info('local-publisher-complete', {
      changed: result.changed,
      newPhotos: result.newPhotos.length,
      changedPhotos: result.changedPhotos.length,
      removedPhotos: result.removedPhotos.length,
      revision: result.revision,
      generationID: result.generationID,
      uploadedOriginals: result.uploadedPhotos.length,
    })
  }, (error) => logger.error('publication-lease-release-failed', errorFields(error)))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main().catch((error) => {
    createLogger(process.env.GENERATOR_LOG_LEVEL === 'silent' ? 'silent' : 'info')
      .error('local-publisher-fatal', errorFields(error))
    process.exitCode = 1
  })
}
