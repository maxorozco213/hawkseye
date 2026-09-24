import { resolve } from 'node:path'
import type { PublisherUIConfig } from './types.js'

function lines(value: string | undefined): string[] {
  return [...new Set((value ?? '').split(/\r?\n/).map((entry) => entry.trim()).filter(Boolean))]
}

function directories(value: string | undefined, name: string): string[] {
  return lines(value).map((entry) => {
    if (entry.startsWith('/') || entry.includes('\\') || entry.split('/').some((part) => !part || part === '.' || part === '..')) {
      throw new Error(`${name} contains an invalid directory: ${entry}`)
    }
    return entry
  })
}

export function loadConfig(environment: NodeJS.ProcessEnv = process.env): PublisherUIConfig {
  const photoRoot = environment.IMAGE_DIRECTORY?.trim()
  const stateDirectory = environment.GENERATOR_STATE_DIRECTORY?.trim()
  const projectDirectory = environment.PUBLISHER_PROJECT_DIRECTORY?.trim()
  const includedDirectories = directories(environment.PUBLISHER_INCLUDED_DIRECTORIES, 'PUBLISHER_INCLUDED_DIRECTORIES')
  if (!photoRoot) throw new Error('IMAGE_DIRECTORY is required')
  if (!stateDirectory) throw new Error('GENERATOR_STATE_DIRECTORY is required')
  if (!projectDirectory) throw new Error('PUBLISHER_PROJECT_DIRECTORY is required')
  if (!includedDirectories.length) throw new Error('PUBLISHER_INCLUDED_DIRECTORIES is required')
  const port = Number(environment.PUBLISHER_UI_PORT || 0)
  if (!Number.isSafeInteger(port) || port < 0 || port > 65535) throw new Error('PUBLISHER_UI_PORT must be 0 through 65535')
  return {
    photoRoot: resolve(photoRoot),
    stateDirectory: resolve(stateDirectory),
    cacheDirectory: resolve(projectDirectory, '.local/publisher-ui/thumbnails'),
    projectDirectory: resolve(projectDirectory),
    publisherScript: resolve(projectDirectory, 'scripts/publish-local-photos.sh'),
    includedDirectories,
    excludedDirectories: directories(environment.GENERATOR_EXCLUDED_DIRECTORIES, 'GENERATOR_EXCLUDED_DIRECTORIES'),
    backendURL: environment.GENERATOR_BACKEND_URL?.trim() || undefined,
    port,
  }
}
