import { describe, it, expect } from 'vitest'
import sharp from 'sharp'
import { extractPhotoMetadata } from '../src/library/exif.js'

describe('photo EXIF', () => {
  it('extracts a real image capture date and camera, preserving the offset', async () => {
    const bytes = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'red' } })
      .withExif({ IFD0: { Make: 'SONY', Model: 'ILCE-7M3' }, IFD2: {
        DateTimeOriginal: '2025:05:11 14:30:00', SubSecTimeOriginal: '25', OffsetTimeOriginal: '-07:00', LensModel: 'Test lens', FocalLength: '34.6', ISOSpeedRatings: '400',
      } }).jpeg().toBuffer()
    const result = await extractPhotoMetadata((await sharp(bytes).metadata()).exif)
    expect(result.date).toBe('2025-05-11T21:30:00.250Z')
    expect(result.metadata.FocalLength).toEqual(['35'])
    expect(result.metadata.ISO).toEqual(['400'])
    expect(result.metadata.cameraModel).toEqual(['ILCE-7M3'])
    expect(result.metadata.captureTimezone).toEqual(['-07:00'])
  })
  it('flags an unknown timezone and never uses the host timezone', async () => {
    const bytes = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'red' } })
      .withExif({ IFD2: { DateTimeOriginal: '2025:05:11 14:30:00' } }).jpeg().toBuffer()
    const result = await extractPhotoMetadata((await sharp(bytes).metadata()).exif)
    expect(result.date).toBe('2025-05-11T14:30:00.000Z')
    expect(result.metadata.captureTimezone).toEqual(['unknown (UTC placeholder)'])
  })
  it('leaves missing or malformed EXIF undated', async () => {
    expect((await extractPhotoMetadata(undefined)).date).toBeUndefined()
    expect((await extractPhotoMetadata(Buffer.from('broken'))).date).toBeUndefined()
  })
})
