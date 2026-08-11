import { existsSync } from 'fs'
import {
   mkdtemp,
   mkdir,
   readFile,
   rename,
   rm,
   stat,
   utimes,
   writeFile,
} from 'fs/promises'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import sharp from 'sharp'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { scanImages } from './image-scanner/cache'
import { photoID } from './image-scanner/photo-metadata'
import { runImageScan } from './image-scanner/run'

async function temporaryWorkspace() {
   const root = await mkdtemp(join(tmpdir(), 'photo-library-scan-'))
   return {
      root,
      imageDirectory: join(root, 'library'),
      frontendRoot: join(root, 'frontend'),
   }
}

async function createImage(path: string, background: string) {
   await mkdir(dirname(path), { recursive: true })
   await sharp({
      create: {
         width: 12,
         height: 8,
         channels: 3,
         background,
      },
   })
      .jpeg()
      .toFile(path)
}

async function runIsolatedScan(
   imageDirectory: string,
   frontendRoot: string,
   extraEnvironment: NodeJS.ProcessEnv = {}
) {
   await runImageScan({
      frontendRoot,
      environment: {
         IMAGE_DIRECTORY: imageDirectory,
         PUBLIC_API_BASE_URL: '/api',
         ...extraEnvironment,
      },
   })
}

async function readManifest(frontendRoot: string) {
   return JSON.parse(
      await readFile(
         join(frontendRoot, 'src', 'content', '.photo-library-scan.json'),
         'utf8'
      )
   ) as {
      photoCount: number
      albumCount: number
      assets: Record<string, { id: string; storageKey: string }>
   }
}

afterEach(() => {
   vi.restoreAllMocks()
})

describe('scan-images', () => {
   it('discovers supported images recursively while ignoring hidden and unsupported files', async () => {
      const workspace = await temporaryWorkspace()

      try {
         await createImage(
            join(workspace.imageDirectory, 'zebra', 'second.JPG'),
            '#336699'
         )
         await createImage(
            join(workspace.imageDirectory, 'alpha', 'first.png'),
            '#993366'
         )
         await createImage(
            join(workspace.imageDirectory, '.hidden', 'ignored.jpg'),
            '#669933'
         )
         await writeFile(
            join(workspace.imageDirectory, 'alpha', 'notes.txt'),
            'not an image'
         )

         await expect(scanImages(workspace.imageDirectory)).resolves.toEqual([
            join(workspace.imageDirectory, 'alpha', 'first.png'),
            join(workspace.imageDirectory, 'zebra', 'second.JPG'),
         ])
      } finally {
         await rm(workspace.root, { recursive: true, force: true })
      }
   })

   it('builds generated content and a persistent manifest on the first scan', async () => {
      const workspace = await temporaryWorkspace()

      try {
         await createImage(
            join(workspace.imageDirectory, 'featured', 'hero.jpg'),
            '#336699'
         )
         await createImage(
            join(workspace.imageDirectory, 'Trips', 'Day One', 'lake.jpg'),
            '#993366'
         )
         await runIsolatedScan(workspace.imageDirectory, workspace.frontendRoot)

         const contentDirectory = join(workspace.frontendRoot, 'src', 'content')
         const manifest = await readManifest(workspace.frontendRoot)
         expect(manifest).toMatchObject({ photoCount: 2, albumCount: 2 })
         expect(
            existsSync(join(contentDirectory, 'featured', 'index.md'))
         ).toBe(true)
         expect(
            existsSync(
               join(
                  contentDirectory,
                  'photos',
                  photoID('Trips/Day One/lake.jpg'),
                  'image.webp'
               )
            )
         ).toBe(true)
         expect(
            existsSync(
               join(contentDirectory, 'albums', 'trips', 'day-one', 'index.md')
            )
         ).toBe(true)
         expect(existsSync(join(contentDirectory, 'albums', 'index.md'))).toBe(
            false
         )
      } finally {
         await rm(workspace.root, { recursive: true, force: true })
      }
   })

   it('removes a legacy root album index during a scan', async () => {
      const workspace = await temporaryWorkspace()

      try {
         const rootAlbumIndex = join(
            workspace.frontendRoot,
            'src',
            'content',
            'albums',
            'index.md'
         )
         await mkdir(dirname(rootAlbumIndex), { recursive: true })
         await createImage(
            join(workspace.imageDirectory, 'Trips', 'lake.jpg'),
            '#336699'
         )

         await runIsolatedScan(workspace.imageDirectory, workspace.frontendRoot)
         await writeFile(rootAlbumIndex, 'legacy generated album index\n')
         await runIsolatedScan(workspace.imageDirectory, workspace.frontendRoot)

         expect(existsSync(rootAlbumIndex)).toBe(false)
      } finally {
         await rm(workspace.root, { recursive: true, force: true })
      }
   })

   it('removes generated photos and albums deleted from the source library', async () => {
      const workspace = await temporaryWorkspace()

      try {
         const removedSource = join(
            workspace.imageDirectory,
            'Trips',
            'Removed',
            'photo.jpg'
         )
         const retainedSource = join(
            workspace.imageDirectory,
            'Trips',
            'Retained',
            'photo.jpg'
         )
         await createImage(removedSource, '#336699')
         await createImage(retainedSource, '#993366')
         await runIsolatedScan(workspace.imageDirectory, workspace.frontendRoot)

         const contentDirectory = join(workspace.frontendRoot, 'src', 'content')
         const removedPhotoDirectory = join(
            contentDirectory,
            'photos',
            photoID('Trips/Removed/photo.jpg')
         )
         const removedAlbumDirectory = join(
            contentDirectory,
            'albums',
            'trips',
            'removed'
         )
         await rm(removedSource)
         await runIsolatedScan(workspace.imageDirectory, workspace.frontendRoot)

         expect(existsSync(removedPhotoDirectory)).toBe(false)
         expect(existsSync(removedAlbumDirectory)).toBe(false)
         expect((await readManifest(workspace.frontendRoot)).photoCount).toBe(1)
      } finally {
         await rm(workspace.root, { recursive: true, force: true })
      }
   })

   it('publishes an empty generated library after the final source is removed', async () => {
      const workspace = await temporaryWorkspace()

      try {
         const sourcePath = join(workspace.imageDirectory, 'Trips', 'photo.jpg')
         await createImage(sourcePath, '#336699')
         await runIsolatedScan(workspace.imageDirectory, workspace.frontendRoot)
         await rm(sourcePath)
         await runIsolatedScan(workspace.imageDirectory, workspace.frontendRoot)

         const contentDirectory = join(workspace.frontendRoot, 'src', 'content')
         expect(
            await readFile(
               join(contentDirectory, 'featured', 'index.md'),
               'utf8'
            )
         ).toContain('title: "Featured"')
         expect(
            await readFile(
               join(contentDirectory, '.photo-library-scan.json'),
               'utf8'
            )
         ).toContain('"photoCount": 0')
         expect(
            existsSync(join(contentDirectory, 'albums', 'trips', 'index.md'))
         ).toBe(false)
      } finally {
         await rm(workspace.root, { recursive: true, force: true })
      }
   })

   it('skips unchanged thumbnail work on a cache hit', async () => {
      const workspace = await temporaryWorkspace()
      const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)

      try {
         await createImage(
            join(workspace.imageDirectory, 'Trips', 'lake.jpg'),
            '#336699'
         )
         await runIsolatedScan(workspace.imageDirectory, workspace.frontendRoot)

         const thumbnailPath = join(
            workspace.frontendRoot,
            'src',
            'content',
            'photos',
            photoID('Trips/lake.jpg'),
            'image.webp'
         )
         const firstWrite = await stat(thumbnailPath)

         await new Promise((resolve) => setTimeout(resolve, 25))
         await runIsolatedScan(workspace.imageDirectory, workspace.frontendRoot)

         expect((await stat(thumbnailPath)).mtimeMs).toBe(firstWrite.mtimeMs)
         expect(log.mock.calls.flat().join('\n')).toContain('Cache hit')
      } finally {
         await rm(workspace.root, { recursive: true, force: true })
      }
   })

   it('refreshes a thumbnail when a source is replaced with matching size and mtime', async () => {
      const workspace = await temporaryWorkspace()

      try {
         const sourcePath = join(workspace.imageDirectory, 'Trips', 'lake.jpg')
         await createImage(sourcePath, '#336699')
         await runIsolatedScan(workspace.imageDirectory, workspace.frontendRoot)

         const thumbnailPath = join(
            workspace.frontendRoot,
            'src',
            'content',
            'photos',
            photoID('Trips/lake.jpg'),
            'image.webp'
         )
         const sourceDetails = await stat(sourcePath)
         const firstThumbnailWrite = await stat(thumbnailPath)

         await new Promise((resolve) => setTimeout(resolve, 25))
         await createImage(sourcePath, '#336699')
         await utimes(sourcePath, sourceDetails.atime, sourceDetails.mtime)
         expect((await stat(sourcePath)).size).toBe(sourceDetails.size)

         await runIsolatedScan(workspace.imageDirectory, workspace.frontendRoot)

         expect((await stat(thumbnailPath)).mtimeMs).toBeGreaterThan(
            firstThumbnailWrite.mtimeMs
         )
      } finally {
         await rm(workspace.root, { recursive: true, force: true })
      }
   })

   it('keeps the same generated asset when an image moves between albums', async () => {
      const workspace = await temporaryWorkspace()

      try {
         const oldPath = join(
            workspace.imageDirectory,
            'Trips',
            'Day One',
            'lake.jpg'
         )
         await createImage(oldPath, '#336699')
         await runIsolatedScan(workspace.imageDirectory, workspace.frontendRoot)

         const contentDirectory = join(workspace.frontendRoot, 'src', 'content')
         const stableID = photoID('Trips/Day One/lake.jpg')
         const thumbnailPath = join(
            contentDirectory,
            'photos',
            stableID,
            'image.webp'
         )
         const firstWrite = await stat(thumbnailPath)

         const newPath = join(
            workspace.imageDirectory,
            'Trips',
            'Day Two',
            'lake.jpg'
         )
         await mkdir(dirname(newPath), { recursive: true })
         await rename(oldPath, newPath)
         await new Promise((resolve) => setTimeout(resolve, 25))
         await runIsolatedScan(workspace.imageDirectory, workspace.frontendRoot)

         expect(existsSync(thumbnailPath)).toBe(true)
         expect((await stat(thumbnailPath)).mtimeMs).toBe(firstWrite.mtimeMs)
         expect(
            existsSync(
               join(
                  contentDirectory,
                  'photos',
                  photoID('Trips/Day Two/lake.jpg')
               )
            )
         ).toBe(false)
         expect(
            existsSync(
               join(contentDirectory, 'albums', 'trips', 'day-one', 'index.md')
            )
         ).toBe(false)
         expect(
            existsSync(
               join(contentDirectory, 'albums', 'trips', 'day-two', 'index.md')
            )
         ).toBe(true)

         const photoRecord = JSON.parse(
            await readFile(
               join(contentDirectory, 'photos', stableID, 'index.json'),
               'utf8'
            )
         ) as { storageKey: string }
         expect(photoRecord.storageKey).toBe('library/Trips/Day One/lake.jpg')
         expect((await readManifest(workspace.frontendRoot)).photoCount).toBe(1)
      } finally {
         await rm(workspace.root, { recursive: true, force: true })
      }
   })
})
