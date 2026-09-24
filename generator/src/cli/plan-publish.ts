import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { parseExcludedDirectories } from '../library/exclusions.js';
import {
   formatInventorySummary,
   inventoryAgainstManifest,
   loadProductionManifest,
   requireManifestRevision,
} from '../publishing/production-manifest.js';

async function main() {
  const imageDirectory = process.env.IMAGE_DIRECTORY?.trim()
  if (!imageDirectory) throw new Error('IMAGE_DIRECTORY is required')

  const stateDirectory = process.env.GENERATOR_STATE_DIRECTORY?.trim() || '/state'
  const targets = [...new Set(process.argv.slice(2).map((value) => value.trim()).filter(Boolean))]
  if (targets.length === 0) throw new Error('at least one target directory is required')

  for (const target of targets) {
    const details = await stat(join(imageDirectory, target))
    if (!details.isDirectory()) throw new Error(`target is not a directory: ${target}`)
  }

  const manifest = await loadProductionManifest(stateDirectory)
  requireManifestRevision(manifest)
  const inventory = await inventoryAgainstManifest(
    imageDirectory,
    targets,
    manifest,
    new Set(parseExcludedDirectories(process.env.GENERATOR_EXCLUDED_DIRECTORIES)),
  )

  for (const line of formatInventorySummary(manifest, inventory)) console.log(line)

  const newPhotos = inventory.reduce((total, target) => total + target.newPhotos, 0)
  console.log(`Append plan: ${newPhotos} new photos`)
  console.log(`PUBLISH_NEW_COUNT=${newPhotos}`)
}

void main().catch((error) => {
  console.error(`Append publish planning failed: ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
})
