import { createHash, randomBytes } from 'node:crypto'
import type { PublisherAction } from './types.js'

export const actionFlags: Record<PublisherAction, string> = {
  check: '--check',
  'sync-manifest': '--sync-manifest',
  'sync-featured': '--sync-featured',
  'publish-new': '--publish',
  'full-sync': '--full-sync',
  'refresh-metadata': '--refresh-metadata',
  'publish-featured': '--publish-featured',
}

export const writeActions = new Set<PublisherAction>(['publish-new', 'full-sync', 'refresh-metadata', 'publish-featured'])

export function isPublisherAction(value: string): value is PublisherAction {
  return Object.hasOwn(actionFlags, value)
}

export interface ActionSummary {
  action: PublisherAction
  title: string
  description: string
  scope: string[]
  backend: string
  featuredPhotos?: number
}

export function actionSummary(action: PublisherAction, scope: string[], backend: string, featuredPhotos: number): ActionSummary {
  const copy: Record<PublisherAction, [string, string]> = {
    check: ['Check', 'Compare local photos with the cached production manifest.'],
    'sync-manifest': ['Sync manifest', 'Read the authoritative production catalog and update the local manifest.'],
    'sync-featured': ['Import current featured', 'Read the current production featured selection and save it locally.'],
    'publish-new': ['Publish new photos', 'Append photos missing from the production manifest.'],
    'full-sync': ['Full sync', 'Authoritatively add, update, and remove production photos to match the configured local scope.'],
    'refresh-metadata': ['Refresh metadata', 'Update matching production rows with local EXIF metadata without uploading image data.'],
    'publish-featured': ['Publish featured', 'Replace the production featured selection with the saved local order.'],
  }
  return { action, title: copy[action][0], description: copy[action][1], scope, backend, ...(action === 'publish-featured' ? { featuredPhotos } : {}) }
}

export class ConfirmationStore {
  private tokens = new Map<string, { fingerprint: string; expiresAt: number }>()
  constructor(private readonly lifetimeMs = 60_000) {}
  issue(summary: ActionSummary) {
    const token = randomBytes(24).toString('base64url')
    this.tokens.set(token, { fingerprint: this.fingerprint(summary), expiresAt: Date.now() + this.lifetimeMs })
    return token
  }
  consume(token: string, summary: ActionSummary) {
    const record = this.tokens.get(token)
    this.tokens.delete(token)
    return Boolean(record && record.expiresAt >= Date.now() && record.fingerprint === this.fingerprint(summary))
  }
  private fingerprint(summary: ActionSummary) { return createHash('sha256').update(JSON.stringify(summary)).digest('hex') }
}
