import { describe, expect, it } from 'vitest'
import { actionFlags, actionSummary, ConfirmationStore, isPublisherAction, writeActions } from '../src/actions.js'

describe('publisher actions', () => {
  it('uses a closed action map and confirms every write', () => {
    expect(isPublisherAction('full-sync')).toBe(true)
    expect(isPublisherAction('rm -rf')).toBe(false)
    expect(actionFlags['publish-new']).toBe('--publish')
    expect([...writeActions].sort()).toEqual(['full-sync', 'publish-featured', 'publish-new', 'refresh-metadata'])
  })
  it('makes confirmation tokens single-use and state-specific', () => {
    const store = new ConfirmationStore()
    const summary = actionSummary('publish-featured', ['Travel'], 'production', 3)
    const token = store.issue(summary)
    expect(store.consume(token, { ...summary, featuredPhotos: 4 })).toBe(false)
    const valid = store.issue(summary)
    expect(store.consume(valid, summary)).toBe(true)
    expect(store.consume(valid, summary)).toBe(false)
  })
})
