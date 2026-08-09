// @vitest-environment node

import { experimental_AstroContainer as AstroContainer } from 'astro/container'
import { beforeEach, describe, expect, it } from 'vitest'
import Header from './Header.astro'
import AlbumCard from './albums/AlbumCard.astro'

describe('Astro components', () => {
   let container: AstroContainer

   beforeEach(async () => {
      container = await AstroContainer.create()
   })

   it('renders navigation and marks the current section active', async () => {
      const html = await container.renderToString(Header, {
         props: { currentPath: '/albums/washington' },
      })

      expect(html).toContain('aria-label="Main navigation"')
      expect(html).toContain('aria-label="Maximilian H. Orozco"')
      expect(html).not.toContain('site-header__name--animated')
      expect(html).toMatch(
         /href="\/albums\/"\s+class="site-header__link is-active"/
      )
      expect(html).toMatch(/href="\/"\s+class="site-header__link"/)
   })

   it('animates the site name on the home page', async () => {
      const html = await container.renderToString(Header, {
         props: { currentPath: '/' },
      })

      expect(html).toContain('site-header__name--animated')
      expect(html).toContain('style="--letter-index: 0"')
      expect(html).toMatch(/>\s*M\s+<\/span>/)
   })

   it('renders album details with an accessible missing-cover fallback', async () => {
      const html = await container.renderToString(AlbumCard, {
         props: {
            slug: 'washington/seattle',
            title: 'Seattle',
            description: 'City walks',
            date: new Date('2026-07-04T12:00:00Z'),
            photoCount: 3,
         },
      })

      expect(html).toContain('href="/albums/washington/seattle/"')
      expect(html).toContain('>Seattle</h2>')
      expect(html).toContain('3 photos')
      expect(html).toContain('City walks')
      expect(html).toContain('aria-label="Cover image for Seattle is missing"')
   })
})
