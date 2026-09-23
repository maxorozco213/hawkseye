import { describe, expect, it } from 'vitest'
import { createLogger, parseLogLevel } from '../src/shared/logger.js'

describe('generator logging', () => {
  it('parses the configured log level', () => {
    expect(parseLogLevel()).toBe('info')
    expect(parseLogLevel(' DEBUG ')).toBe('debug')
    expect(parseLogLevel('silent')).toBe('silent')
    expect(() => parseLogLevel('verbose')).toThrow('GENERATOR_LOG_LEVEL')
  })

  it('keeps debug details opt-in', () => {
    expect(createLogger('info').enabled('info')).toBe(true)
    expect(createLogger('info').enabled('debug')).toBe(false)
    expect(createLogger('debug').enabled('debug')).toBe(true)
    expect(createLogger('silent').enabled('info')).toBe(false)
  })
})
