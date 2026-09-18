// @vitest-environment node
import type { APIContext } from 'astro'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GET } from '../../src/pages/healthz'

afterEach(() => {
   vi.unstubAllGlobals()
   vi.unstubAllEnvs()
})

describe('portfolio readiness', () => {
   it.each([503, 500, 302])('is unavailable when the backend returns %s', async (status) => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('internal details', { status })))
      const response = await GET({} as APIContext)
      expect(response.status).toBe(503)
      expect(await response.text()).not.toContain('internal details')
      expect(response.headers.get('cache-control')).toBe('no-store')
   })

   it('is unavailable when the backend cannot be reached', async () => {
      vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('connection refused')))
      expect((await GET({} as APIContext)).status).toBe(503)
   })

   it('checks the configured backend without following redirects or caching', async () => {
      vi.stubEnv('API_PROXY_TARGET', 'http://backend:4000')
      const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 200 }))
      vi.stubGlobal('fetch', fetch)
      const response = await GET({} as APIContext)
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({ status: 'healthy', services: { frontend: 'healthy', backend: 'healthy' } })
      expect(response.headers.get('cache-control')).toBe('no-store')
      expect(fetch).toHaveBeenCalledWith('http://backend:4000/healthz', expect.objectContaining({
         redirect: 'manual', cache: 'no-store', signal: expect.any(AbortSignal),
      }))
   })

   it('times out a hung backend and returns unavailable', async () => {
      vi.useFakeTimers()
      try {
         vi.stubGlobal('fetch', (_url: string, { signal }: RequestInit) =>
            new Promise((_resolve, reject) => signal!.addEventListener('abort', () => reject(signal!.reason))))
         const response = GET({} as APIContext)
         await vi.advanceTimersByTimeAsync(2500)
         expect((await response).status).toBe(503)
      } finally {
         vi.useRealTimers()
      }
   })

   it('reports failed dependencies while the frontend remains reachable', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({
         status: 'degraded', services: { database: 'down', object_storage: 'healthy' },
      }, { status: 503 })))
      const response = await GET({} as APIContext)
      expect(response.status).toBe(503)
      expect(await response.json()).toEqual({
         status: 'degraded', services: { frontend: 'healthy', backend: 'down', database: 'down', object_storage: 'healthy' },
      })
   })

   it.each([
      { status: 'down', services: { database: 'healthy', object_storage: 'healthy' } },
      { status: 'healthy', services: { database: 'healthy' } },
      { status: 'healthy', services: { database: 'unknown', object_storage: 'healthy' } },
      { unexpected: true },
   ])('does not accept an invalid or failed JSON health report: %j', async (report) => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(report)))
      expect((await GET({} as APIContext)).status).toBe(503)
   })

   it('accepts a healthy report from the new backend', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({
         status: 'healthy', services: { database: 'healthy', object_storage: 'healthy' },
      })))
      expect((await GET({} as APIContext)).status).toBe(200)
   })
})
