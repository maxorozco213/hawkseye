import { stat } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { BackendClient } from './backend-client.js'
import { configFromEnvironment, PhotoGenerator } from './generator.js'
import { pathIsExcluded } from './exclusions.js'
import { createLogger, errorFields } from './logger.js'
import { discoverImages, relativePath } from './scanner.js'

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

async function assertNoCatalogRemovals(
  root: string,
  targets: string[],
  client: BackendClient,
  logger: ReturnType<typeof createLogger>,
  excludedDirectories: ReadonlySet<string>,
) {
  const missing: string[] = []
  const excluded: string[] = []
  for (const target of targets) {
    const [localFiles, catalog] = await Promise.all([
      discoverImages(join(root, target), root, excludedDirectories),
      client.catalog(target),
    ])
    const localPaths = new Set(localFiles.map((path) => relativePath(root, path)))
    const catalogPaths = catalog
      .map((photo) => photo.sourcePath)
      .filter((path): path is string => Boolean(path))
    const classification = classifyCatalogPaths(
      localPaths,
      catalogPaths,
      excludedDirectories,
    )
    missing.push(...classification.missing)
    excluded.push(...classification.excluded)
    logger.info('local-publisher-scope-preflight', {
      scopePath: target,
      localPhotos: localPaths.size,
      catalogPhotos: catalogPaths.length,
      newPhotos: [...localPaths].filter((path) => !catalogPaths.includes(path)).length,
      excludedProductionPhotos: classification.excluded.length,
      missingCatalogPhotos: classification.missing.length,
    })
  }
  console.log(`Production removals from exclusions: ${excluded.length}`)
  if (missing.length > 0) {
    const sample = missing.slice(0, 20).join(', ')
    const remainder = missing.length > 20 ? `, and ${missing.length - 20} more` : ''
    throw new Error(
      `refusing to publish because ${missing.length} catalog photo(s) are absent locally: ${sample}${remainder}`,
    )
  }
}

async function main() {
  const targets = cleanTargets(process.argv.slice(2))
  const config = configFromEnvironment()
  const logger = createLogger(config.logLevel)
  logger.info('local-publisher-start', {
    imageDirectory: config.imageDirectory,
    stateDirectory: config.stateDirectory,
    backendURL: config.backendURL,
    targetDirectories: targets,
    logLevel: config.logLevel,
  })

  await validateLocalTargets(config.imageDirectory, targets)
  const client = new BackendClient(config)
  const excludedDirectories = new Set(config.excludedDirectories ?? [])
  await client.withPublicationLease(async () => {
    const settings = await client.siteSettings()
    logger.info('local-publisher-settings-preserved', {
      title: settings.title,
      featuredPhotos: settings.photos.length,
    })
    await assertNoCatalogRemovals(
      config.imageDirectory,
      targets,
      client,
      logger,
      excludedDirectories,
    )

    const result = await new PhotoGenerator(config, client).reconcile(targets, settings)
    for (const line of formatUploadedPhotoSummary(result.uploadedPhotos)) console.log(line)
    logger.info('local-publisher-complete', {
      changed: result.changed,
      photos: result.photos,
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
