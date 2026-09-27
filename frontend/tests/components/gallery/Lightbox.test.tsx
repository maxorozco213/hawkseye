import { act, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { GalleryImage } from '../../../src/components/gallery/Gallery'
import { albumLabel, Lightbox } from '../../../src/components/gallery/Lightbox'

vi.mock('lib/imagePreload', () => ({ preloadImage: vi.fn() }))

const images: GalleryImage[] = [
   {
      src: '/one.jpg',
      thumbSrc: '/one-thumb.jpg',
      alt: 'First photo',
      width: 800,
      height: 600,
      albums: ['travel/walla-walla-wa', 'travel'],
   },
   {
      src: '/two.jpg',
      thumbSrc: '/two-thumb.jpg',
      alt: 'Second photo',
      width: 600,
      height: 800,
   },
]

describe('Lightbox', () => {
   beforeEach(() => {
      vi.mocked(window.matchMedia).mockReturnValue({
         matches: true,
      } as MediaQueryList)
   })

   it('renders in a portal and exposes bounded navigation', async () => {
      const user = userEvent.setup()
      const onNext = vi.fn()
      const onPrev = vi.fn()
      render(
         <Lightbox
            images={images}
            currentIndex={0}
            getThumbnailElement={() => null}
            onClose={vi.fn()}
            onNext={onNext}
            onPrev={onPrev}
         />
      )

      expect(screen.getByRole('dialog')).toBeInTheDocument()
      expect(screen.getByAltText('First photo')).toHaveAttribute(
         'src',
         '/one.jpg'
      )
      expect(screen.getByText('1 / 2')).toBeInTheDocument()
      expect(screen.getByText('Walla Walla WA')).toHaveClass('lightbox__album')
      expect(screen.queryByText('Travel')).not.toBeInTheDocument()
      expect(
         screen.getByRole('button', { name: 'Previous image' })
      ).toBeDisabled()

      await user.click(screen.getByRole('button', { name: 'Next image' }))
      expect(onNext).toHaveBeenCalledOnce()
      fireEvent.keyDown(window, { key: 'ArrowRight' })
      expect(onNext).toHaveBeenCalledTimes(2)
      fireEvent.keyDown(window, { key: 'ArrowLeft' })
      expect(onPrev).not.toHaveBeenCalled()
   })

   it('closes with Escape or when the full image fails', () => {
      const onClose = vi.fn()
      const { unmount } = render(
         <Lightbox
            images={images}
            currentIndex={1}
            getThumbnailElement={() => null}
            onClose={onClose}
            onNext={vi.fn()}
            onPrev={vi.fn()}
         />
      )

      fireEvent.keyDown(window, { key: 'Escape' })
      expect(onClose).toHaveBeenCalledOnce()

      unmount()
      onClose.mockClear()
      render(
         <Lightbox
            images={images}
            currentIndex={1}
            getThumbnailElement={() => null}
            onClose={onClose}
            onNext={vi.fn()}
            onPrev={vi.fn()}
         />
      )
      fireEvent.error(screen.getByAltText('Second photo'))
      expect(onClose).toHaveBeenCalledOnce()
   })

   it('does not show a spinner while the full image loads', () => {
      render(
         <Lightbox
            images={images}
            currentIndex={0}
            getThumbnailElement={() => null}
            onClose={vi.fn()}
            onNext={vi.fn()}
            onPrev={vi.fn()}
         />
      )

      expect(screen.queryByLabelText('Loading image')).not.toBeInTheDocument()
      expect(screen.getByAltText('First photo')).toHaveStyle({ opacity: 0 })
   })

   it('navigates with horizontal swipes', () => {
      const onNext = vi.fn()
      render(
         <Lightbox
            images={images}
            currentIndex={0}
            getThumbnailElement={() => null}
            onClose={vi.fn()}
            onNext={onNext}
            onPrev={vi.fn()}
         />
      )

      const content = document.querySelector('.lightbox__content')
      expect(content).not.toBeNull()
      if (!content) return

      fireEvent.touchStart(content, {
         touches: [{ clientX: 240, clientY: 300 }],
      })
      fireEvent.touchMove(content, {
         touches: [{ clientX: 140, clientY: 300 }],
      })
      fireEvent.touchEnd(content)

      expect(onNext).toHaveBeenCalledOnce()
   })
})

it('hides idle controls and restores them on tap and image change', () => {
   vi.useFakeTimers()
   try {
      const props = { images, currentIndex: 0, getThumbnailElement: () => null,
         onClose: vi.fn(), onNext: vi.fn(), onPrev: vi.fn() }
      const { rerender, unmount } = render(<Lightbox {...props} />)
      const dialog = screen.getByRole('dialog')
      act(() => { vi.advanceTimersByTime(3000) })
      expect(dialog).toHaveClass('is-controls-hidden')
      expect(screen.getByText('Walla Walla WA')).toBeInTheDocument()
      fireEvent.click(screen.getByAltText('First photo'))
      expect(dialog).not.toHaveClass('is-controls-hidden')
      act(() => { vi.advanceTimersByTime(3000) })
      expect(dialog).toHaveClass('is-controls-hidden')
      fireEvent.pointerMove(dialog)
      expect(dialog).not.toHaveClass('is-controls-hidden')
      act(() => { vi.advanceTimersByTime(3000) })
      rerender(<Lightbox {...props} currentIndex={1} />)
      expect(dialog).not.toHaveClass('is-controls-hidden')
      unmount()
   } finally {
      vi.useRealTimers()
   }
})

it('formats the first album path as a compact label', () => {
   expect(albumLabel('travel/mexico-city-mx')).toBe('Mexico City MX')
   expect(albumLabel()).toBeUndefined()
})
