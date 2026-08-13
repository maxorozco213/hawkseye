import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { extname, isAbsolute, join } from 'node:path'
import { errorFields, type GeneratorLogger } from './logger.js'
import { supportedExtensions } from './scanner.js'

export const featuredConfigFilename = 'featured.json'

export interface FeaturedConfig {
  paths: string[]
  fingerprint: string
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
    return { paths: [], fingerprint: fingerprint('missing') }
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
    return { paths: [], fingerprint: fingerprint(contents) }
  }
  if (!Array.isArray(parsed)) {
    logger.error('featured-config-error', {
      configPath,
      reason: 'wrong-shape',
      expected: 'array-of-source-relative-paths',
    })
    return { paths: [], fingerprint: fingerprint(contents) }
  }

  const result: string[] = []
  const seen = new Set<string>()
  for (const entry of parsed) {
    if (typeof entry !== 'string') {
      logEntry(logger, configPath, entry, 'non-string')
      continue
    }
    const value = entry.trim()
    const reason = invalidPathReason(value)
    if (reason) {
      logEntry(logger, configPath, entry, reason)
      continue
    }
    if (seen.has(value)) {
      logEntry(logger, configPath, entry, 'duplicate')
      continue
    }
    seen.add(value)
    result.push(value)
  }
  return { paths: result, fingerprint: fingerprint(contents) }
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
