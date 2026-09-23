import { stat } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { BackendClient, type PublishSettings } from '../publishing/backend-client.js'
import { readFeaturedConfig } from '../library/featured.js'
import { configFromEnvironment } from '../publishing/generator.js'
import { createLogger, errorFields, type GeneratorLogger } from '../shared/logger.js'
import type { GeneratorConfig } from '../shared/types.js'

export async function publishFeatured(
  config: GeneratorConfig,
  client = new BackendClient(config),
  logger: GeneratorLogger = createLogger(config.logLevel),
) {
  const imageDirectory = await stat(config.imageDirectory).catch(() => undefined)
  if (!imageDirectory?.isDirectory()) {
    throw new Error(`Image directory does not exist: ${config.imageDirectory}`)
  }

  const featuredConfig = await readFeaturedConfig(config.imageDirectory, logger)
  if (!featuredConfig.valid) {
    throw new Error('featured.json is invalid or unreadable; production was not changed')
  }
  await client.withPublicationLease(async () => {
    const currentSettings = await client.siteSettings()
    const settings: PublishSettings = {
      title: currentSettings.title,
      subtitle: currentSettings.subtitle,
      photos: featuredConfig.paths,
    }
    await client.updateSiteSettings(settings)
    logger.info('featured-publication-complete', {
      featuredPhotos: settings.photos.length,
      fingerprint: featuredConfig.fingerprint,
    })
  }, (error) => logger.error('publication-lease-release-failed', errorFields(error)))
}

async function main() {
  const config = configFromEnvironment()
  const logger = createLogger(config.logLevel)
  logger.info('featured-publisher-start', {
    imageDirectory: config.imageDirectory,
    backendURL: config.backendURL,
  })
  await publishFeatured(config, undefined, logger)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main().catch((error) => {
    createLogger(process.env.GENERATOR_LOG_LEVEL === 'silent' ? 'silent' : 'info')
      .error('featured-publisher-fatal', errorFields(error))
    process.exitCode = 1
  })
}
