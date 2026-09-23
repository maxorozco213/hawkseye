import { BackendClient } from '../publishing/backend-client.js'
import { refreshProductionManifest } from '../publishing/production-manifest.js'

async function main() {
  const sitePassword = process.env.SITE_PASSWORD?.trim()
  if (!sitePassword) throw new Error('SITE_PASSWORD is required')
  const stateDirectory = process.env.GENERATOR_STATE_DIRECTORY?.trim() || '/state'
  const client = new BackendClient({
    backendURL: process.env.GENERATOR_BACKEND_URL?.trim() || 'http://backend:4000',
    sitePassword,
  })
  const manifest = await refreshProductionManifest(
    stateDirectory,
    () => client.catalogManifest(),
  )
  const count = manifest.version === 2 ? manifest.entries.length : manifest.sourcePaths.length
  console.log(
    `Production manifest synchronized: ${count} photos at ${manifest.syncedAt}${manifest.version === 2 ? ` (revision ${manifest.revision})` : ''}`,
  )
}

void main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error)
  console.error(`Production manifest synchronization failed: ${message}`)
  process.exitCode = 1
})
