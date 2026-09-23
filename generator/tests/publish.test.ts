import { describe, expect, it } from 'vitest'
import {
  classifyCatalogPaths,
  cleanTargets,
  formatUploadedPhotoSummary,
  missingCatalogPaths,
} from '../src/cli/publish.js'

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

  it('allows only explicitly excluded missing catalog paths', () => {
    const local = new Set(['California/one.jpg'])

    expect(classifyCatalogPaths(local, [
      'California/one.jpg',
      'California/missing.jpg',
      'California/Private/hidden.jpg',
    ], new Set(['California/Private']))).toEqual({
      excluded: ['California/Private/hidden.jpg'],
      missing: ['California/missing.jpg'],
    })
  })

  it('prints actual original uploads grouped by source directory', () => {
    expect(formatUploadedPhotoSummary([
      'Travel/Japan/temple.jpg',
      'Family/Christmas 2021/two.jpg',
      'root.jpg',
      'Family/Christmas 2021/one.jpg',
      'Travel/Japan/temple.jpg',
    ])).toEqual([
      'New original uploads (4):',
      '  (root) (1)',
      '    root.jpg',
      '  Family/Christmas 2021 (2)',
      '    one.jpg',
      '    two.jpg',
      '  Travel/Japan (1)',
      '    temple.jpg',
    ])
    expect(formatUploadedPhotoSummary([])).toEqual(['New original uploads: none'])
  })
})
