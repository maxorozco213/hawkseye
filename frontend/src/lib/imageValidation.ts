import { extname } from 'path'
import sharp from 'sharp'

export const IMAGE_CONTENT_TYPES: Record<string, string> = {
   '.jpg': 'image/jpeg',
   '.jpeg': 'image/jpeg',
   '.png': 'image/png',
   '.webp': 'image/webp',
   '.avif': 'image/avif',
   '.gif': 'image/gif',
}

export const IMAGE_EXTENSIONS = new Set(Object.keys(IMAGE_CONTENT_TYPES))

const EXPECTED_FORMATS: Record<string, ReadonlySet<string>> = {
   '.jpg': new Set(['jpeg']),
   '.jpeg': new Set(['jpeg']),
   '.png': new Set(['png']),
   '.webp': new Set(['webp']),
   // Sharp/libvips may report an AVIF input as either avif or heif.
   '.avif': new Set(['avif', 'heif']),
   '.gif': new Set(['gif']),
}

function validationError(filePath: string, reason: string, cause?: unknown) {
   return new Error(`Invalid image ${filePath}: ${reason}`, { cause })
}

export async function validateImageFile(filePath: string): Promise<void> {
   const extension = extname(filePath).toLowerCase()
   const expectedFormats = EXPECTED_FORMATS[extension]
   if (!expectedFormats) {
      throw validationError(filePath, `unsupported extension ${extension || '(none)'}`)
   }

   let detectedFormat: string | undefined
   try {
      detectedFormat = (
         await sharp(filePath, { animated: true, failOn: 'warning' }).metadata()
      ).format
   } catch (error) {
      throw validationError(filePath, 'image header could not be read', error)
   }

   if (!detectedFormat || !expectedFormats.has(detectedFormat)) {
      throw validationError(
         filePath,
         `extension ${extension} does not match detected format ${detectedFormat ?? 'unknown'}`
      )
   }

   // metadata() validates the container header. stats() additionally forces
   // libvips to decode pixels, catching truncated or otherwise corrupt images
   // before the importer performs any Garage or Postgres writes.
   try {
      await sharp(filePath, { animated: true, failOn: 'warning' }).stats()
   } catch (error) {
      throw validationError(filePath, 'pixel data could not be decoded', error)
   }
}

export async function validateImageFiles(
   filePaths: string[],
   concurrency = 4,
   onProgress?: (completed: number, total: number, filePath: string) => void
): Promise<void> {
   let nextIndex = 0
   let completed = 0

   const validateNext = async () => {
      while (nextIndex < filePaths.length) {
         const filePath = filePaths[nextIndex++]
         await validateImageFile(filePath)
         completed += 1
         onProgress?.(completed, filePaths.length, filePath)
      }
   }

   await Promise.all(
      Array.from(
         { length: Math.min(Math.max(1, concurrency), filePaths.length) },
         validateNext
      )
   )
}
