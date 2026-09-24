export function metadataScalar(key: string, value: unknown): string {
  return /^FocalLength(?:In35mmFilm|In35mmFormat)?$/.test(key) && Number.isFinite(Number(value))
    ? String(Math.round(Number(value)))
    : String(value)
}

export function captureDate(tags: Record<string, unknown>, metadata: Record<string, string[]>): string | undefined {
  const raw = tags.DateTimeOriginal
  if (typeof raw !== 'string') return undefined
  metadata.captureTimeOriginal = [raw]
  const match = /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/.exec(raw.trim())
  if (!match) return undefined
  const [, year, month, day, hour, minute, second] = match
  const wallTime = `${year}-${month}-${day}T${hour}:${minute}:${second}`
  const check = new Date(`${wallTime}Z`)
  if (!Number.isFinite(check.getTime()) || check.toISOString().slice(0, 19) !== wallTime) return undefined
  const offset = typeof tags.OffsetTimeOriginal === 'string' ? tags.OffsetTimeOriginal.trim() : ''
  const hasOffset = /^[+-](?:0\d|1[0-4]):[0-5]\d$/.test(offset)
  const subseconds = typeof tags.SubSecTimeOriginal === 'string'
    ? tags.SubSecTimeOriginal.replace(/\D/g, '').slice(0, 3).padEnd(3, '0')
    : ''
  const date = new Date(`${wallTime}${subseconds ? `.${subseconds}` : ''}${hasOffset ? offset : 'Z'}`)
  if (!Number.isFinite(date.getTime())) return undefined
  metadata.captureTimezone = [hasOffset ? offset : 'unknown (UTC placeholder)']
  metadata.captureDateSource = ['EXIF DateTimeOriginal']
  return date.toISOString()
}
