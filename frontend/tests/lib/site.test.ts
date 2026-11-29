import { afterEach, describe, expect, it, vi } from 'vitest'
import { pageTitle, siteName } from '../../src/lib/site'

describe('site name', () => {
   afterEach(() => vi.unstubAllEnvs())

   it("defaults to Hawk's Eye", () => {
      vi.stubEnv('PORTFOLIO_SITE_NAME', '  ')

      expect(siteName()).toBe("Hawk's Eye")
      expect(pageTitle('Albums')).toBe("Albums | Hawk's Eye")
   })

   it('uses the configured override', () => {
      vi.stubEnv('PORTFOLIO_SITE_NAME', ' Sample Studio ')

      expect(pageTitle('Recents')).toBe('Recents | Sample Studio')
   })
})
