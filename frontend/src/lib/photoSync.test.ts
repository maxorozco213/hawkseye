import { mkdir, mkdtemp, rm, stat, utimes, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import {
   photoSyncApplicationPathIgnored,
   photoSyncFingerprint,
} from './photoSync'

async function fixture() {
   const root = await mkdtemp(join(tmpdir(), 'photo-sync-'))
   const imports = join(root, 'imports')
   const frontend = join(root, 'frontend')
   await mkdir(join(imports, 'album'), { recursive: true })
   await mkdir(join(frontend, 'src', 'content'), { recursive: true })
   await writeFile(
      join(frontend, 'src', 'page.ts'),
      'export const page = true\n'
   )
   await writeFile(join(frontend, 'src', 'content', 'generated.json'), '{}\n')
   await writeFile(join(imports, 'album', 'photo.jpg'), 'image bytes')
   return { root, imports, frontend }
}

describe('photo sync fingerprints', () => {
   it('uses the same exclusions for source watching and fingerprinting', () => {
      const root = '/app'

      expect(
         photoSyncApplicationPathIgnored(root, '/app/src/page.ts', true)
      ).toBe(false)
      expect(
         photoSyncApplicationPathIgnored(root, '/app/src/page.test.ts', true)
      ).toBe(true)
      expect(
         photoSyncApplicationPathIgnored(root, '/app/src/content/photos')
      ).toBe(true)
      expect(
         photoSyncApplicationPathIgnored(
            root,
            '/app/src/content/featured/index.md',
            true
         )
      ).toBe(false)
      expect(
         photoSyncApplicationPathIgnored(
            root,
            '/app/src/content/featured/index.md'
         )
      ).toBe(false)
      expect(
         photoSyncApplicationPathIgnored(
            root,
            '/app/src/content/albums/trips/index.md',
            true
         )
      ).toBe(true)
      expect(
         photoSyncApplicationPathIgnored(root, '/app/node_modules/package')
      ).toBe(true)
   })

   it('changes for image, sidecar, application, and API configuration changes', async () => {
      const paths = await fixture()

      try {
         const initial = await photoSyncFingerprint(
            paths.imports,
            paths.frontend,
            '/api'
         )
         await writeFile(
            join(paths.imports, 'album', 'photo.jpg.json'),
            '{"title":"Photo"}'
         )
         const sidecar = await photoSyncFingerprint(
            paths.imports,
            paths.frontend,
            '/api'
         )
         await writeFile(
            join(paths.frontend, 'src', 'page.ts'),
            'export const page = false\n'
         )
         const application = await photoSyncFingerprint(
            paths.imports,
            paths.frontend,
            '/api'
         )
         const publicURL = await photoSyncFingerprint(
            paths.imports,
            paths.frontend,
            '/portfolio-api'
         )
         const storageURL = await photoSyncFingerprint(
            paths.imports,
            paths.frontend,
            '/api',
            'http://new-backend/api'
         )

         expect([
            ...new Set([initial, sidecar, application, publicURL, storageURL]),
         ]).toHaveLength(5)
      } finally {
         await rm(paths.root, { recursive: true, force: true })
      }
   })

   it('ignores generated content changes', async () => {
      const paths = await fixture()

      try {
         const initial = await photoSyncFingerprint(
            paths.imports,
            paths.frontend,
            '/api'
         )
         await writeFile(
            join(paths.frontend, 'src', 'content', 'generated.json'),
            '{"changed":true}\n'
         )

         await expect(
            photoSyncFingerprint(paths.imports, paths.frontend, '/api')
         ).resolves.toBe(initial)
      } finally {
         await rm(paths.root, { recursive: true, force: true })
      }
   })

   it('changes when featured curation changes', async () => {
      const paths = await fixture()

      try {
         await mkdir(join(paths.frontend, 'src', 'content', 'featured'))
         const featuredPath = join(
            paths.frontend,
            'src',
            'content',
            'featured',
            'index.md'
         )
         await writeFile(featuredPath, '---\ntitle: First\n---\n')
         const initial = await photoSyncFingerprint(
            paths.imports,
            paths.frontend,
            '/api'
         )

         await writeFile(featuredPath, '---\ntitle: Updated\n---\n')

         await expect(
            photoSyncFingerprint(paths.imports, paths.frontend, '/api')
         ).resolves.not.toBe(initial)
      } finally {
         await rm(paths.root, { recursive: true, force: true })
      }
   })

   it('detects an image replacement that preserves size and mtime', async () => {
      const paths = await fixture()

      try {
         const imagePath = join(paths.imports, 'album', 'photo.jpg')
         const originalDetails = await stat(imagePath)
         const initial = await photoSyncFingerprint(
            paths.imports,
            paths.frontend,
            '/api'
         )

         await new Promise((resolve) => setTimeout(resolve, 10))
         await writeFile(imagePath, 'other bytes')
         await utimes(imagePath, originalDetails.atime, originalDetails.mtime)

         await expect(
            photoSyncFingerprint(paths.imports, paths.frontend, '/api')
         ).resolves.not.toBe(initial)
      } finally {
         await rm(paths.root, { recursive: true, force: true })
      }
   })
})
