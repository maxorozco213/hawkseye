import { mkdtemp, rm, stat, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { syncOriginals } from './remote-library'
import type { GeneratedPhoto } from './types'

const temporaryDirectories: string[] = []

async function photoFixture() {
   const directory = await mkdtemp(join(tmpdir(), 'photo-storage-sync-'))
   temporaryDirectories.push(directory)
   const sourcePath = join(directory, 'photo.jpg')
   await writeFile(sourcePath, 'original image bytes')
   const details = await stat(sourcePath)
   const photo: GeneratedPhoto = {
      id: 'photo',
      sourcePath,
      title: 'Photo',
      alt: 'Photo',
      tags: [],
      albums: [],
      directAlbums: [],
      albumRefs: [],
      featured: false,
      metadata: {},
      image: 'image.webp',
      storageKey: 'library/album/photo.jpg',
   }
   return {
      directory,
      photo,
      versions: {
         'album/photo.jpg': `${details.size}:${details.mtimeMs}`,
      },
   }
}

afterEach(async () => {
   vi.unstubAllGlobals()
   await Promise.all(
      temporaryDirectories.splice(0).map((directory) =>
         rm(directory, { recursive: true, force: true })
      )
   )
})

describe('Garage original synchronization', () => {
   it('trusts matching cached versions during an incremental scan', async () => {
      const fixture = await photoFixture()
      const fetchMock = vi.fn()
      vi.stubGlobal('fetch', fetchMock)

      await syncOriginals(
         [fixture.photo],
         'http://backend/api',
         fixture.versions,
         fixture.directory
      )

      expect(fetchMock).not.toHaveBeenCalled()
   })

   it('verifies matching cached versions when requested', async () => {
      const fixture = await photoFixture()
      const fetchMock = vi.fn().mockResolvedValue({
         ok: true,
         status: 200,
         headers: {
            get: (name: string) =>
               name === 'content-length'
                  ? fixture.versions['album/photo.jpg'].split(':')[0]
                  : null,
         },
         text: async () => '',
      })
      vi.stubGlobal('fetch', fetchMock)

      await syncOriginals(
         [fixture.photo],
         'http://backend/api',
         fixture.versions,
         fixture.directory,
         true
      )

      expect(fetchMock).toHaveBeenCalledOnce()
      expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: 'HEAD' })
   })

   it('re-uploads a cached original that is missing from Garage', async () => {
      const fixture = await photoFixture()
      const fetchMock = vi
         .fn()
         .mockResolvedValueOnce({
            ok: false,
            status: 404,
            headers: { get: () => null },
            text: async () => 'not found',
         })
         .mockResolvedValueOnce({
            ok: true,
            status: 201,
            headers: { get: () => null },
            text: async () => '',
         })
      vi.stubGlobal('fetch', fetchMock)

      await syncOriginals(
         [fixture.photo],
         'http://backend/api',
         fixture.versions,
         fixture.directory,
         true
      )

      expect(fetchMock).toHaveBeenCalledTimes(2)
      expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: 'HEAD' })
      expect(fetchMock.mock.calls[1][1]).toMatchObject({ method: 'PUT' })
   })
})
