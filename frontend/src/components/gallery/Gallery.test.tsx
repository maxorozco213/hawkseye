import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Gallery, type GalleryImage } from './Gallery'

const { fetchNextGalleryPage } = vi.hoisted(() => ({
   fetchNextGalleryPage: vi.fn(),
}))

vi.mock('lib/photoImages', () => ({ fetchNextGalleryPage }))
vi.mock('lib/imagePreload', () => ({ preloadImage: vi.fn() }))
vi.mock('./Lightbox', () => ({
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

describe('Gallery', () => {
   beforeEach(() => fetchNextGalleryPage.mockReset())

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

   it('loads the next page from the backend and appends it', async () => {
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
      const user = userEvent.setup()
      render(<Gallery images={images} nextPageURL="/api/photos?page=2" />)

      await user.click(screen.getByRole('button', { name: 'Load more photos' }))

      await waitFor(() => expect(screen.getByAltText('Third photo')).toBeInTheDocument())
      expect(fetchNextGalleryPage).toHaveBeenCalledWith('/api/photos?page=2')
   })

   it('removes thumbnails that fail to load', () => {
      render(<Gallery images={images} />)

      fireEvent.error(screen.getByAltText('First photo'))

      expect(screen.queryByAltText('First photo')).not.toBeInTheDocument()
      expect(screen.getByAltText('Second photo')).toBeInTheDocument()
   })
})
