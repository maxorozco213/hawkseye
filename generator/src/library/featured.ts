import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { errorFields, type GeneratorLogger } from '../shared/logger.js'
import { featuredConfigFilename } from './featured/constants.js'
import { fingerprint, invalidPathReason, logEntry } from './featured/helpers.js'
import type { FeaturedConfig } from './featured/types.js'

export { featuredConfigFilename } from './featured/constants.js'
export type { FeaturedConfig } from './featured/types.js'

export async function readFeaturedConfig(
  imageDirectory: string,
  logger: GeneratorLogger,
): Promise<FeaturedConfig> {
  const configPath = join(imageDirectory, featuredConfigFilename)
  let contents: string
  try {
    contents = await readFile(configPath, 'utf8')
  } catch (error) {
    logger.error('featured-config-error', {
      configPath,
      reason: 'missing-or-unreadable',
      ...errorFields(error),
    })
    return { paths: [], fingerprint: fingerprint('missing'), valid: false }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(contents)
  } catch (error) {
    logger.error('featured-config-error', {
      configPath,
      reason: 'malformed-json',
      ...errorFields(error),
    })
    return { paths: [], fingerprint: fingerprint(contents), valid: false }
  }
  if (!Array.isArray(parsed)) {
    logger.error('featured-config-error', {
      configPath,
      reason: 'wrong-shape',
      expected: 'array-of-source-relative-paths',
    })
    return { paths: [], fingerprint: fingerprint(contents), valid: false }
  }

  const result: string[] = []
  const seen = new Set<string>()
  let valid = true
  for (const entry of parsed) {
    if (typeof entry !== 'string') {
      logEntry(logger, configPath, entry, 'non-string')
      valid = false
      continue
    }
    const value = entry.trim()
    const reason = invalidPathReason(value)
    if (reason) {
      logEntry(logger, configPath, entry, reason)
      valid = false
      continue
    }
    if (seen.has(value)) {
      logEntry(logger, configPath, entry, 'duplicate')
      valid = false
      continue
    }
    seen.add(value)
    result.push(value)
  }
  return { paths: result, fingerprint: fingerprint(contents), valid }
}

export function selectKnownFeaturedPaths(
  configuredPaths: string[],
  knownPhotoPaths: ReadonlySet<string>,
  imageDirectory: string,
  logger: GeneratorLogger,
): string[] {
  const configPath = join(imageDirectory, featuredConfigFilename)
  return configuredPaths.filter((sourcePath) => {
    if (knownPhotoPaths.has(sourcePath)) return true
    logEntry(logger, configPath, sourcePath, 'unknown-photo')
    return false
  })
}
