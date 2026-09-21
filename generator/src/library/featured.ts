import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { extname, isAbsolute, join } from 'node:path'
import { errorFields, type GeneratorLogger } from '../shared/logger.js'
import { supportedExtensions } from './scanner.js'

export const featuredConfigFilename = 'featured.json'

export interface FeaturedConfig {
  paths: string[]
  fingerprint: string
  valid: boolean
}

function fingerprint(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

function logEntry(logger: GeneratorLogger, configPath: string, entry: unknown, reason: string) {
  logger.error('featured-config-entry-skipped', {
    configPath,
    entry,
    reason,
  })
}

function invalidPathReason(value: string): string | undefined {
  if (!value) return 'empty'
  if (isAbsolute(value) || /^[A-Za-z]:\//.test(value)) return 'absolute'
  if (value.includes('\\')) return 'backslash'
  const parts = value.split('/')
  if (parts.some((part) => part === '..')) return 'traversal'
  if (parts.some((part) => part === '' || part === '.')) return 'invalid-relative-path'
  if (!supportedExtensions.has(extname(value).toLowerCase())) return 'unsupported-image'
  return undefined
}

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
