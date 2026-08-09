import { mkdtemp, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { validateImageFile, validateImageFiles } from './imageValidation'

async function temporaryDirectory() {
   return mkdtemp(join(tmpdir(), 'photo-import-validation-'))
}

describe('photo import image validation', () => {
   it('accepts an image whose decoded format matches its extension', async () => {
      const directory = await temporaryDirectory()
      const imagePath = join(directory, 'photo.jpg')

      try {
         await sharp({
            create: {
               width: 2,
               height: 2,
               channels: 3,
               background: '#336699',
            },
         })
            .jpeg()
            .toFile(imagePath)

         await expect(validateImageFile(imagePath)).resolves.toBeUndefined()
      } finally {
         await rm(directory, { recursive: true, force: true })
      }
   })

   it('rejects a supported extension when the actual format differs', async () => {
      const directory = await temporaryDirectory()
      const imagePath = join(directory, 'renamed.jpg')

      try {
         await sharp({
            create: {
               width: 2,
               height: 2,
               channels: 3,
               background: '#336699',
            },
         })
            .png()
            .toFile(imagePath)

         await expect(validateImageFile(imagePath)).rejects.toThrow(
            'extension .jpg does not match detected format png'
         )
      } finally {
         await rm(directory, { recursive: true, force: true })
      }
   })

   it('rejects corrupt files before import', async () => {
      const directory = await temporaryDirectory()
      const imagePath = join(directory, 'broken.jpg')

      try {
         await writeFile(imagePath, 'not really an image')

         await expect(validateImageFile(imagePath)).rejects.toThrow(
            'image header could not be read'
         )
      } finally {
         await rm(directory, { recursive: true, force: true })
      }
   })

   it('rejects truncated pixel data even when the image header is readable', async () => {
      const directory = await temporaryDirectory()
      const imagePath = join(directory, 'truncated.jpg')

      try {
         const completeImage = await sharp({
            create: {
               width: 100,
               height: 100,
               channels: 3,
               background: '#336699',
            },
         })
            .jpeg()
            .toBuffer()
         await writeFile(imagePath, completeImage.subarray(0, -2))

         await expect(validateImageFile(imagePath)).rejects.toThrow(
            'pixel data could not be decoded'
         )
      } finally {
         await rm(directory, { recursive: true, force: true })
      }
   })

   it('rejects unsupported extensions', async () => {
      await expect(validateImageFile('/tmp/photo.bmp')).rejects.toThrow(
         'unsupported extension .bmp'
      )
   })

   it('reports progress after each successfully validated image', async () => {
      const directory = await temporaryDirectory()
      const imagePaths = [join(directory, 'one.jpg'), join(directory, 'two.jpg')]

      try {
         await Promise.all(
            imagePaths.map((imagePath) =>
               sharp({
                  create: {
                     width: 2,
                     height: 2,
                     channels: 3,
                     background: '#336699',
                  },
               })
                  .jpeg()
                  .toFile(imagePath)
            )
         )
         const progress: Array<[number, number, string]> = []

         await validateImageFiles(
            imagePaths,
            1,
            (completed, total, filePath) => {
               progress.push([completed, total, filePath])
            }
         )

         expect(progress).toEqual([
            [1, 2, imagePaths[0]],
            [2, 2, imagePaths[1]],
         ])
      } finally {
         await rm(directory, { recursive: true, force: true })
      }
   })
})
