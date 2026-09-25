import { mkdir, open, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { BackendClient } from '../publishing/backend-client.js'
import { configFromEnvironment } from '../publishing/generator.js'
import { createLogger, errorFields } from '../shared/logger.js'

async function main() {
  const config = configFromEnvironment()
  const settings = await new BackendClient(config).siteSettings()
  const destination = join(config.imageDirectory, 'featured.json')
  await mkdir(config.imageDirectory, { recursive: true })
  const temporary = join(config.imageDirectory, `.featured.json.${process.pid}.${Date.now()}.tmp`)
  const handle = await open(temporary, 'wx', 0o600)
  try {
    await handle.writeFile(`${JSON.stringify(settings.photos, null, 2)}\n`, 'utf8')
    await handle.sync()
  } finally {
    await handle.close()
  }
  await rename(temporary, destination)
  createLogger(config.logLevel).info('featured-selection-synchronized', { photos: settings.photos.length, destination })
}

void main().catch((error) => {
  createLogger().error('featured-selection-sync-fatal', errorFields(error))
  process.exitCode = 1
})
