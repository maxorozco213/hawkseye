import exifr from 'exifr'
import { metadataAliases } from './exif/constants.js'
import { captureDate, metadataScalar } from './exif/helpers.js'
import type { ExtractedMetadata } from './exif/types.js'

export { metadataExtractionVersion } from './exif/constants.js'
export type { ExtractedMetadata } from './exif/types.js'

export async function extractPhotoMetadata(exif?: Buffer): Promise<ExtractedMetadata> {
  const metadata: Record<string, string[]> = {}
  if (!exif) return { metadata }
  let tags: Record<string, unknown>
  try {
    const tiff = exif.subarray(0, 6).equals(Buffer.from('Exif\0\0')) ? exif.subarray(6) : exif
    tags = await exifr.parse(tiff, { reviveValues: false, translateValues: false }) ?? {}
  } catch {
    return { metadata: { exifStatus: ['unreadable'] } }
  }
  for (const [key, value] of Object.entries(tags)) {
    if (value === null || value === undefined) continue
    if (value instanceof Uint8Array) {
      const ascii = Buffer.from(value).toString('ascii').replace(/\0+$/, '')
      metadata[key] = [/^[\x20-\x7e]+$/.test(ascii) ? ascii : Buffer.from(value).toString('hex')]
      continue
    }
    const values = Array.isArray(value) ? value : [value]
    const scalars = values.filter((v) => ['string', 'number', 'boolean'].includes(typeof v))
    if (scalars.length) metadata[key] = scalars.map((value) => metadataScalar(key, value))
  }
  for (const [tag, key] of Object.entries(metadataAliases)) {
    const value = tags[tag]
    if (typeof value === 'string' || typeof value === 'number') metadata[key] = [String(value)]
  }
  return { date: captureDate(tags, metadata), metadata }
}
