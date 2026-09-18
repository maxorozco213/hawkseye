import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
   calculateMasonryLayout,
   Gallery,
   type GalleryImage,
} from '../../../src/components/gallery/Gallery'

const { fetchNextGalleryPage } = vi.hoisted(() => ({
   fetchNextGalleryPage: vi.fn(),
}))

vi.mock('lib/photoImages', () => ({ fetchNextGalleryPage }))
vi.mock('lib/imagePreload', () => ({ preloadImage: vi.fn() }))
vi.mock('../../../src/components/gallery/Lightbox', () => ({
   Lightbox: ({
      images,
      currentIndex,
      onClose,
      onNext,
      onPrev,
   }: {
      images: GalleryImage[]
      currentIndex: number
      onClose: () => void
      onNext: () => void
      onPrev: () => void
   }) => (
      <div role="dialog" aria-label="Image lightbox">
         <span>{images[currentIndex].src}</span>
         <span>
            {currentIndex + 1} / {images.length}
         </span>
         <button onClick={onPrev}>Previous</button>
         <button onClick={onNext}>Next</button>
         <button onClick={onClose}>Close</button>
      </div>
   ),
}))

const images: GalleryImage[] = [
   {
      key: 'library/one.jpg',
      src: '/one.jpg',
      thumbSrc: '/one-thumb.jpg',
      alt: 'First photo',
      width: 800,
      height: 600,
   },
   {
      key: 'library/two.jpg',
      src: '/two.jpg',
      thumbSrc: '/two-thumb.jpg',
      alt: 'Second photo',
      width: 600,
      height: 800,
   },
]

let triggerIntersection = (_isIntersecting = true) => {}

describe('Gallery', () => {
   beforeEach(() => {
      fetchNextGalleryPage.mockReset()
      class MockIntersectionObserver {
         observe = vi.fn()
         disconnect = vi.fn()
         unobserve = vi.fn()
         takeRecords = vi.fn(() => [])
         root = null
         rootMargin = ''
         thresholds: number[] = []

         constructor(callback: IntersectionObserverCallback) {
            triggerIntersection = (isIntersecting = true) => {
               callback(
                  [{ isIntersecting } as IntersectionObserverEntry],
                  {} as IntersectionObserver
               )
            }
         }
      }
      vi.stubGlobal('IntersectionObserver', MockIntersectionObserver)
   })

   it('opens from the keyboard, navigates, and closes', async () => {
      const user = userEvent.setup()
      render(<Gallery images={images} />)

      const first = screen.getByRole('button', { name: 'View First photo' })
      first.focus()
      await user.keyboard('{Enter}')
      expect(screen.getByRole('dialog')).toHaveTextContent('1 / 2')
      expect(document.body).toHaveClass('lightbox-open')

      await user.click(screen.getByRole('button', { name: 'Next' }))
      expect(screen.getByRole('dialog')).toHaveTextContent('2 / 2')

      await user.click(screen.getByRole('button', { name: 'Close' }))
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      expect(document.body).not.toHaveClass('lightbox-open')
   })

   it('keeps existing masonry positions when photos are appended', () => {
      const initialLayout = calculateMasonryLayout(images, 2, 600, 12)
      const appendedLayout = calculateMasonryLayout(
         [
            ...images,
            {
               src: '/three.jpg',
               thumbSrc: '/three-thumb.jpg',
               alt: 'Third photo',
               width: 1200,
               height: 800,
            },
         ],
         2,
         600,
         12
      )

      expect(appendedLayout.items.slice(0, images.length)).toEqual(
         initialLayout.items
      )
   })

   it('keeps the open photo selected when more photos are appended', async () => {
      const user = userEvent.setup()
      const { rerender } = render(<Gallery images={images} />)

      await user.click(screen.getByRole('button', { name: 'View First photo' }))
      expect(screen.getByRole('dialog')).toHaveTextContent('/one.jpg')

      rerender(
         <Gallery
            images={[
               ...images,
               {
                  src: '/three.jpg',
                  thumbSrc: '/three-thumb.jpg',
                  alt: 'Third photo',
                  width: 800,
                  height: 600,
               },
            ]}
         />
      )

      expect(screen.getByRole('dialog')).toHaveTextContent('1 / 3')
      expect(screen.getByRole('dialog')).toHaveTextContent('/one.jpg')
   })

   it('loads the next page when the pagination sentinel enters view', async () => {
      vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(600)
      fetchNextGalleryPage.mockResolvedValue({
         images: [
            {
               key: 'library/three.jpg',
               src: '/three.jpg',
               thumbSrc: '/three-thumb.jpg',
               alt: 'Third photo',
               width: 800,
               height: 600,
            },
         ],
         nextPageURL: undefined,
      })
      render(<Gallery images={images} nextPageURL="/api/photos?page=2" />)

      await waitFor(() =>
         expect(document.querySelector('.gallery')).toHaveClass(
            'gallery--positioned'
         )
      )
      const existingPositions = screen
         .getAllByRole('button', { name: /View .* photo/ })
         .map((button) => button.getAttribute('style'))

      expect(
         screen.queryByRole('button', { name: 'Load more photos' })
      ).not.toBeInTheDocument()
      triggerIntersection(false)
      expect(fetchNextGalleryPage).not.toHaveBeenCalled()
      triggerIntersection()

      await waitFor(() => expect(screen.getByAltText('Third photo')).toBeInTheDocument())
      expect(fetchNextGalleryPage).toHaveBeenCalledWith('/api/photos?page=2')
      expect(
         screen
            .getAllByRole('button')
            .map((button) => button.getAttribute('aria-label'))
      ).toEqual(['View First photo', 'View Second photo', 'View Third photo'])
      expect(
         screen
            .getAllByRole('button', { name: /View .* photo/ })
            .slice(0, images.length)
            .map((button) => button.getAttribute('style'))
      ).toEqual(existingPositions)
   })

   it('removes thumbnails that fail to load', () => {
      render(<Gallery images={images} />)

      fireEvent.error(screen.getByAltText('First photo'))

      expect(screen.queryByAltText('First photo')).not.toBeInTheDocument()
      expect(screen.getByAltText('Second photo')).toBeInTheDocument()
   })
})
