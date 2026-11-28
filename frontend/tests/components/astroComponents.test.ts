// @vitest-environment node

import { experimental_AstroContainer as AstroContainer } from 'astro/container'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Header from '../../src/components/Header.astro'
import HawkDrawing from '../../src/components/HawkDrawing.astro'
import AlbumCard from '../../src/components/albums/AlbumCard.astro'

describe('Astro components', () => {
   let container: AstroContainer

   beforeEach(async () => {
      vi.stubEnv('PORTFOLIO_SITE_NAME', '')
      container = await AstroContainer.create()
   })

   afterEach(() => vi.unstubAllEnvs())

   it('renders navigation and marks the current section active', async () => {
      const html = await container.renderToString(Header, {
         props: { currentPath: '/albums/washington' },
      })

      expect(html).toContain('aria-label="Main navigation"')
      expect(html).toContain('aria-label="Photo Portfolio"')
      expect(html).not.toContain('site-header__name--animated')
      expect(html).toMatch(
         /href="\/albums\/"\s+class="site-header__link is-active"/
      )
      expect(html).toMatch(/href="\/"\s+class="site-header__link"/)
   })

   it('animates the site name on the home page', async () => {
      vi.stubEnv('PORTFOLIO_SITE_NAME', 'Sample Studio')
      const html = await container.renderToString(Header, {
         props: { currentPath: '/' },
      })

      expect(html).toContain('site-header__name--animated')
      expect(html).toContain('style="--letter-index: 0"')
      expect(html).toContain('aria-label="Sample Studio"')
      expect(html).toMatch(/>\s*S\s+<\/span>/)
   })

   it('hides navigation for home-only access', async () => {
      const html = await container.renderToString(Header, {
         props: { currentPath: '/', showNavigation: false },
      })

      expect(html).not.toContain('aria-label="Main navigation"')
      expect(html).not.toContain('href="/albums/"')
      expect(html).toContain('aria-label="Photo Portfolio"')
   })

   it('renders one animated hawk image', async () => {
      const html = await container.renderToString(HawkDrawing)

      expect(html).toContain('src="/hawk-low-poly-animated.webp"')
      expect(html).toContain('data-replay-animation')
      expect(html.match(/<img\b/g)).toHaveLength(1)
   })

   it('contains the translated hawk artwork within its mobile section', async () => {
      const html = await container.renderToString(HawkDrawing)

      expect(html).toMatch(
         /class="hawk-drawing"[^>]*style="overflow-x: clip"/
      )
   })

   it('renders album details with an accessible missing-cover fallback', async () => {
      const html = await container.renderToString(AlbumCard, {
         props: {
            slug: 'washington/seattle',
            title: 'Seattle',
            date: '2025-12-04T12:00:00Z',
            endDate: '2026-07-04T12:00:00Z',
            photoCount: 3,
         },
      })

      expect(html).toContain('href="/albums/washington/seattle/"')
      expect(html).toContain('>Seattle</h2>')
      expect(html).toContain('Dec 2025 – Jul 2026')
      expect(html).toContain('3 photos')
      expect(html).toContain('aria-label="Cover image for Seattle is missing"')
   })
})
