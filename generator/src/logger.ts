export type GeneratorLogLevel = 'silent' | 'info' | 'debug'
type OutputLevel = 'error' | 'info' | 'debug'

const logRanks: Record<GeneratorLogLevel, number> = {
  silent: 0,
  info: 1,
  debug: 2,
}

export interface GeneratorLogger {
  readonly level: GeneratorLogLevel
  enabled(level: Exclude<GeneratorLogLevel, 'silent'>): boolean
  info(event: string, fields?: Record<string, unknown>): void
  debug(event: string, fields?: Record<string, unknown>): void
  error(event: string, fields?: Record<string, unknown>): void
}

function write(level: OutputLevel, event: string, fields?: Record<string, unknown>) {
  const record = {
    timestamp: new Date().toISOString(),
    level,
    event,
    ...fields,
  }
  const line = JSON.stringify(record)
  if (level === 'error') console.error(line)
  else console.log(line)
}

export function createLogger(level: GeneratorLogLevel = 'info'): GeneratorLogger {
  const enabled = (requested: Exclude<GeneratorLogLevel, 'silent'>) => logRanks[level] >= logRanks[requested]
  return {
    level,
    enabled,
    info: (event, fields) => { if (enabled('info')) write('info', event, fields) },
    debug: (event, fields) => { if (enabled('debug')) write('debug', event, fields) },
    error: (event, fields) => { if (enabled('info')) write('error', event, fields) },
  }
}

export function parseLogLevel(value?: string): GeneratorLogLevel {
  const level = value?.trim().toLowerCase() || 'info'
  if (level === 'silent' || level === 'info' || level === 'debug') return level
  throw new Error(`GENERATOR_LOG_LEVEL must be silent, info, or debug; received: ${value}`)
}

export function errorFields(error: unknown): Record<string, string> {
  if (error instanceof Error) {
    return {
      error: error.message,
      ...(error.stack ? { stack: error.stack } : {}),
    }
  }
  return { error: String(error) }
}
