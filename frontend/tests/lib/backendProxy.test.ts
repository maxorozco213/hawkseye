import { afterEach, describe, expect, it, vi } from 'vitest'
import { proxyBackend } from '../../src/lib/backendProxy'

afterEach(() => {
   vi.restoreAllMocks()
})

describe('backend proxy', () => {
   it('rejects methods outside the route allowlist without contacting the backend', async () => {
      const fetchMock = vi.spyOn(globalThis, 'fetch')
      const handler = proxyBackend('/api', { allowedMethods: ['GET', 'HEAD'] })

      const response = await handler({
         request: new Request('http://portfolio.test/api/v1/photos', { method: 'DELETE' }),
         params: { path: 'v1/photos' },
      } as unknown as Parameters<typeof handler>[0])

      expect(response).toBeInstanceOf(Response)
      expect((response as Response).status).toBe(405)
      expect((response as Response).headers.get('allow')).toBe('GET, HEAD')
      expect(fetchMock).not.toHaveBeenCalled()
   })
})
