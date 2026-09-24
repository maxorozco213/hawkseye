import { createHash } from 'node:crypto'
import { extname, isAbsolute } from 'node:path'
import type { GeneratorLogger } from '../../shared/logger.js'
import { supportedExtensions } from '../scanner.js'

export function fingerprint(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

export function logEntry(logger: GeneratorLogger, configPath: string, entry: unknown, reason: string) {
  logger.error('featured-config-entry-skipped', { configPath, entry, reason })
}

export function invalidPathReason(value: string): string | undefined {
  if (!value) return 'empty'
  if (isAbsolute(value) || /^[A-Za-z]:\//.test(value)) return 'absolute'
  if (value.includes('\\')) return 'backslash'
  const parts = value.split('/')
  if (parts.some((part) => part === '..')) return 'traversal'
  if (parts.some((part) => part === '' || part === '.')) return 'invalid-relative-path'
  if (!supportedExtensions.has(extname(value).toLowerCase())) return 'unsupported-image'
  return undefined
}
