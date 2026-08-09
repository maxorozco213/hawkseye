import { mkdir, mkdtemp, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import { observeFingerprint, photoSyncFingerprint } from './photoSync'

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
            ...new Set([
               initial,
               sidecar,
               application,
               publicURL,
               storageURL,
            ]),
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
})

describe('photo sync stability', () => {
   it('publishes only after the same unapplied fingerprint is observed twice', () => {
      const first = observeFingerprint(
         { applied: 'old', pending: '' },
         'new',
         true
      )
      const second = observeFingerprint(first.observation, 'new', true)

      expect(first.shouldPublish).toBe(false)
      expect(second.shouldPublish).toBe(true)
   })

   it('forces publication when static output is missing', () => {
      const first = observeFingerprint(
         { applied: 'current', pending: '' },
         'current',
         false
      )
      const second = observeFingerprint(first.observation, 'current', false)

      expect(first.shouldPublish).toBe(false)
      expect(second.shouldPublish).toBe(true)
   })
})
