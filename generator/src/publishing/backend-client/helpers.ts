import type { CatalogManifest, CatalogPhoto } from '../../shared/types.js'

export function isCatalogPhoto(value: unknown): value is CatalogPhoto {
  if (!value || typeof value !== 'object') return false
  const photo = value as Record<string, unknown>
  return typeof photo.key === 'string' && (
    photo.sourcePath === undefined || typeof photo.sourcePath === 'string'
  )
}

function isCatalogManifestEntry(value: unknown): value is CatalogManifest['photos'][number] {
  if (!value || typeof value !== 'object') return false
  const entry = value as Record<string, unknown>
  if (typeof entry.sourcePath !== 'string' || entry.sourcePath === '') return false
  return ['originalKey', 'thumbnailKey', 'fingerprint', 'thumbnailVersion']
    .every((field) => entry[field] === undefined || typeof entry[field] === 'string')
}

export function isCatalogManifest(value: unknown): value is CatalogManifest {
  if (!value || typeof value !== 'object') return false
  const manifest = value as Record<string, unknown>
  return Number.isSafeInteger(manifest.revision)
    && Number(manifest.revision) >= 1
    && Array.isArray(manifest.photos)
    && manifest.photos.every(isCatalogManifestEntry)
}
