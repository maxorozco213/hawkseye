import { BackendClient } from './backend-client.js'
import { refreshProductionManifest } from './production-manifest.js'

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
    () => client.catalog(),
  )
  console.log(
    `Production manifest synchronized: ${manifest.sourcePaths.length} photos at ${manifest.syncedAt}`,
  )
}

void main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error)
  console.error(`Production manifest synchronization failed: ${message}`)
  process.exitCode = 1
})
