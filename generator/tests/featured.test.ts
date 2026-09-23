import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readFeaturedConfig, selectKnownFeaturedPaths } from '../src/library/featured.js'
import type { GeneratorLogger } from '../src/shared/logger.js'

function testLogger(errors: Array<{ event: string; fields?: Record<string, unknown> }>): GeneratorLogger {
  return {
    level: 'info',
    enabled: () => true,
    info: () => undefined,
    debug: () => undefined,
    error: (event, fields) => { errors.push({ event, fields }) },
  }
}

const directories: string[] = []

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })))
})

describe('featured config', () => {
  it('keeps valid paths in order while logging invalid entries', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'portfolio-featured-'))
    directories.push(directory)
    await writeFile(join(directory, 'featured.json'), JSON.stringify([
      'portraits/person.jpg',
      '',
      12,
      'portraits/person.jpg',
      '../outside.jpg',
      '/absolute.jpg',
      'portraits\\person.jpg',
      'notes.txt',
      'missing.jpg',
    ]))
    const errors: Array<{ event: string; fields?: Record<string, unknown> }> = []
    const logger = testLogger(errors)

    const configured = await readFeaturedConfig(directory, logger)
    const selected = selectKnownFeaturedPaths(
      configured.paths,
      new Set(['portraits/person.jpg']),
      directory,
      logger,
    )

    expect(configured.paths).toEqual(['portraits/person.jpg', 'missing.jpg'])
    expect(configured.valid).toBe(false)
    expect(selected).toEqual(['portraits/person.jpg'])
    expect(errors.map((entry) => entry.fields?.reason)).toEqual([
      'empty',
      'non-string',
      'duplicate',
      'traversal',
      'absolute',
      'backslash',
      'unsupported-image',
      'unknown-photo',
    ])
  })

  it('logs missing and malformed configs and returns an empty selection', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'portfolio-featured-'))
    directories.push(directory)
    const errors: Array<{ event: string; fields?: Record<string, unknown> }> = []
    const logger = testLogger(errors)

    const missing = await readFeaturedConfig(directory, logger)
    expect(missing.paths).toEqual([])
    expect(missing.valid).toBe(false)
    await writeFile(join(directory, 'featured.json'), '{not json')
    const malformed = await readFeaturedConfig(directory, logger)
    expect(malformed.paths).toEqual([])
    expect(malformed.valid).toBe(false)
    await writeFile(join(directory, 'featured.json'), JSON.stringify({ photos: [] }))
    const wrongShape = await readFeaturedConfig(directory, logger)
    expect(wrongShape.paths).toEqual([])
    expect(wrongShape.valid).toBe(false)

    await writeFile(join(directory, 'featured.json'), '[]')
    const intentionalEmpty = await readFeaturedConfig(directory, logger)
    expect(intentionalEmpty.paths).toEqual([])
    expect(intentionalEmpty.valid).toBe(true)

    expect(errors.map((entry) => entry.fields?.reason)).toEqual([
      'missing-or-unreadable',
      'malformed-json',
      'wrong-shape',
    ])
  })
})
