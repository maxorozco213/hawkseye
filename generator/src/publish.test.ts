import { describe, expect, it } from 'vitest'
import { cleanTargets, missingCatalogPaths } from './publish.js'

describe('local publisher safety', () => {
  it('keeps only unique explicit scopes', () => {
    expect(cleanTargets([' California ', 'Family', 'California'])).toEqual(['California', 'Family'])
  })

  it('rejects paths that can leave the configured photo root', () => {
    expect(() => cleanTargets(['../imports'])).toThrow('invalid target directory')
    expect(() => cleanTargets(['/imports'])).toThrow('invalid target directory')
    expect(() => cleanTargets(['California\\private'])).toThrow('invalid target directory')
  })

  it('finds catalog entries that a scoped reconciliation would remove', () => {
    const local = new Set(['California/one.jpg', 'California/three.jpg'])
    expect(missingCatalogPaths(local, [
      'California/one.jpg',
      'California/two.jpg',
    ])).toEqual(['California/two.jpg'])
  })
})
