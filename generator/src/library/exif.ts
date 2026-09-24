import exifr from 'exifr'

export const metadataExtractionVersion = '2'
export interface ExtractedMetadata {
  date?: string
  metadata: Record<string, string[]>
}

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
    if (scalars.length) metadata[key] = scalars.map((v) =>
      /^FocalLength(?:In35mmFilm|In35mmFormat)?$/.test(key) && Number.isFinite(Number(v))
        ? String(Math.round(Number(v))) : String(v))
  }
  for (const [tag, key] of Object.entries({ Make: 'cameraMake', Model: 'cameraModel', LensModel: 'lens',
    ISO: 'iso', FNumber: 'aperture', ExposureTime: 'exposureSeconds' })) {
    const value = tags[tag]
    if (typeof value === 'string' || typeof value === 'number') metadata[key] = [String(value)]
  }
  const raw = tags.DateTimeOriginal
  if (typeof raw !== 'string') return { metadata }
  metadata.captureTimeOriginal = [raw]
  const match = /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/.exec(raw.trim())
  if (!match) return { metadata }
  const [, year, month, day, hour, minute, second] = match
  const wallTime = `${year}-${month}-${day}T${hour}:${minute}:${second}`
  const check = new Date(`${wallTime}Z`)
  if (!Number.isFinite(check.getTime()) || check.toISOString().slice(0, 19) !== wallTime) return { metadata }
  const offset = typeof tags.OffsetTimeOriginal === 'string' ? tags.OffsetTimeOriginal.trim() : ''
  const hasOffset = /^[+-](?:0\d|1[0-4]):[0-5]\d$/.test(offset)
  const subseconds = typeof tags.SubSecTimeOriginal === 'string'
    ? tags.SubSecTimeOriginal.replace(/\D/g, '').slice(0, 3).padEnd(3, '0')
    : ''
  const date = new Date(`${wallTime}${subseconds ? `.${subseconds}` : ''}${hasOffset ? offset : 'Z'}`)
  if (!Number.isFinite(date.getTime())) return { metadata }
  metadata.captureTimezone = [hasOffset ? offset : 'unknown (UTC placeholder)']
  metadata.captureDateSource = ['EXIF DateTimeOriginal']
  return { date: date.toISOString(), metadata }
}
