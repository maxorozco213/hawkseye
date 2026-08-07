import { beforeEach, describe, expect, it, vi } from 'vitest'

describe('photo catalog', () => {
   beforeEach(() => {
      vi.resetModules()
   })

   it('loads catalog URLs and reuses the in-flight request', async () => {
      const fetchMock = vi.fn().mockResolvedValue({
         ok: true,
         json: vi.fn().mockResolvedValue({
            photos: [
               { key: 'library/a.jpg', url: '/api/v1/photos/library/a.jpg' },
            ],
         }),
      })
      vi.stubGlobal('fetch', fetchMock)
      const { loadPhotoCatalog } = await import('./photoCatalog')

      const first = loadPhotoCatalog()
      const second = loadPhotoCatalog()

      expect(first).toBe(second)
      await expect(first).resolves.toEqual(
         new Map([['library/a.jpg', '/api/v1/photos/library/a.jpg']])
      )
      expect(fetchMock).toHaveBeenCalledOnce()
      expect(fetchMock).toHaveBeenCalledWith('/api/v1/photos', {
         cache: 'force-cache',
      })
   })

   it('rejects unsuccessful responses', async () => {
      vi.stubGlobal(
         'fetch',
         vi.fn().mockResolvedValue({ ok: false, status: 503 })
      )
      const { loadPhotoCatalog } = await import('./photoCatalog')

      await expect(loadPhotoCatalog()).rejects.toThrow('photo catalog: 503')
   })
})
