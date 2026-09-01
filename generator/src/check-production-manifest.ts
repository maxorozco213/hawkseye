import {
  formatInventorySummary,
  inventoryAgainstManifest,
  loadProductionManifest,
  type ProductionManifest,
} from './production-manifest.js'

async function printUnknownInventory(photoRoot: string, targets: string[], error: unknown) {
  const message = error instanceof Error ? error.message : String(error)
  console.log(`Production manifest unavailable: ${message}`)
  const emptyManifest: ProductionManifest = {
    version: 1,
    source: 'production-catalog',
    syncedAt: new Date(0).toISOString(),
    sourcePaths: [],
  }
  const inventory = await inventoryAgainstManifest(photoRoot, targets, emptyManifest)
  let localPhotos = 0
  for (const target of inventory) {
    localPhotos += target.localPhotos
    console.log(`  ${target.target}: ${target.localPhotos} local, new unknown`)
  }
  console.log(`  Total: ${localPhotos} local, new unknown`)
}

async function main() {
  const photoRoot = process.env.IMAGE_DIRECTORY?.trim()
  const stateDirectory = process.env.GENERATOR_STATE_DIRECTORY?.trim()
  if (!photoRoot) throw new Error('IMAGE_DIRECTORY is required')
  if (!stateDirectory) throw new Error('GENERATOR_STATE_DIRECTORY is required')

  const targets = process.argv.slice(2)
  let manifest: ProductionManifest
  try {
    manifest = await loadProductionManifest(stateDirectory)
  } catch (error) {
    await printUnknownInventory(photoRoot, targets, error)
    return
  }
  const inventory = await inventoryAgainstManifest(photoRoot, targets, manifest)
  for (const line of formatInventorySummary(manifest, inventory)) console.log(line)
}

void main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error)
  console.error(`Local photo inventory failed: ${message}`)
  process.exitCode = 1
})
