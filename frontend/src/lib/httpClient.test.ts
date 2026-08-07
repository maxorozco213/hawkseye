import { afterEach, describe, expect, it, vi } from 'vitest'
import { apiClient, http, setAuthToken } from './httpClient'

afterEach(() => setAuthToken())

describe('HTTP client', () => {
   it('sets and clears the bearer token', () => {
      setAuthToken('secret-token')
      expect(apiClient.defaults.headers.common.Authorization).toBe(
         'Bearer secret-token'
      )

      setAuthToken()
      expect(apiClient.defaults.headers.common.Authorization).toBeUndefined()
   })

   it('unwraps response data', async () => {
      const get = vi.spyOn(apiClient, 'get').mockResolvedValue({
         data: { healthy: true },
      } as never)

      await expect(http.get('/healthz')).resolves.toEqual({ healthy: true })
      expect(get).toHaveBeenCalledWith('/healthz', undefined)
   })

   it('normalizes API error messages and status codes', async () => {
      const request = apiClient.get('/broken', {
         adapter: async () =>
            Promise.reject({
               response: {
                  status: 422,
                  data: { message: 'Invalid photo' },
               },
            }),
      })

      await expect(request).rejects.toMatchObject({
         message: 'Invalid photo',
         status: 422,
      })
   })
})
