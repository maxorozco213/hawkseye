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

      expect(screen.getByAltText('First photo').parentElement).toHaveStyle({
         transform: 'translate3d(-100px, 0, 0)',
      })
      expect(document.querySelector('img[src="/two.jpg"]')).toBeInTheDocument()

      fireEvent.touchEnd(content)

      expect(onNext).toHaveBeenCalledOnce()
   })

   it('snaps back after a short horizontal drag', () => {
      vi.useFakeTimers()
      vi.mocked(window.matchMedia).mockReturnValue({ matches: false } as MediaQueryList)
      const onNext = vi.fn()
      try {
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

         fireEvent.touchStart(content, { touches: [{ clientX: 240, clientY: 300 }] })
         fireEvent.touchMove(content, { touches: [{ clientX: 220, clientY: 300 }] })
         fireEvent.touchEnd(content)

         expect(onNext).not.toHaveBeenCalled()
         expect(screen.getByAltText('First photo').parentElement).toHaveStyle({
            transform: 'translate3d(0px, 0, 0)',
         })
         expect(screen.getByRole('button', { name: 'Next image' })).toBeDisabled()

         act(() => { vi.advanceTimersByTime(260) })
         expect(screen.getByRole('button', { name: 'Next image' })).toBeEnabled()
      } finally {
         vi.useRealTimers()
      }
   })

   it('slides in the requested direction before button navigation completes', async () => {
      vi.useFakeTimers()
      vi.mocked(window.matchMedia).mockReturnValue({ matches: false } as MediaQueryList)
      try {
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

         fireEvent.click(screen.getByRole('button', { name: 'Next image' }))

         expect(screen.getByAltText('First photo').parentElement).toHaveStyle({
            transform: `translate3d(-${window.innerWidth}px, 0, 0)`,
         })
         expect(onNext).not.toHaveBeenCalled()

         act(() => { vi.advanceTimersByTime(260) })
         expect(onNext).toHaveBeenCalledOnce()
      } finally {
         vi.useRealTimers()
      }
   })

   it('toggles fullscreen when the browser supports it', async () => {
      const user = userEvent.setup()
      const requestFullscreen = vi.fn().mockResolvedValue(undefined)
      const exitFullscreen = vi.fn().mockResolvedValue(undefined)
      const originalFullscreenEnabled = Object.getOwnPropertyDescriptor(document, 'fullscreenEnabled')
      const originalFullscreenElement = Object.getOwnPropertyDescriptor(document, 'fullscreenElement')
      const originalExitFullscreen = Object.getOwnPropertyDescriptor(document, 'exitFullscreen')
      const originalRequestFullscreen = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'requestFullscreen')

      Object.defineProperty(document, 'fullscreenEnabled', { configurable: true, value: true })
      Object.defineProperty(document, 'fullscreenElement', { configurable: true, writable: true, value: null })
      Object.defineProperty(document, 'exitFullscreen', { configurable: true, value: exitFullscreen })
      Object.defineProperty(HTMLElement.prototype, 'requestFullscreen', { configurable: true, value: requestFullscreen })

      try {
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

         const enterButton = screen.getByRole('button', { name: 'Enter fullscreen' })
         await user.click(enterButton)
         expect(requestFullscreen).toHaveBeenCalledOnce()

         Object.defineProperty(document, 'fullscreenElement', {
            configurable: true,
            writable: true,
            value: document.querySelector('.lightbox__content'),
         })
         fireEvent(document, new Event('fullscreenchange'))

         await user.click(screen.getByRole('button', { name: 'Exit fullscreen' }))
         expect(exitFullscreen).toHaveBeenCalledOnce()
      } finally {
         if (originalFullscreenEnabled) Object.defineProperty(document, 'fullscreenEnabled', originalFullscreenEnabled)
         else Reflect.deleteProperty(document, 'fullscreenEnabled')
         if (originalFullscreenElement) Object.defineProperty(document, 'fullscreenElement', originalFullscreenElement)
         else Reflect.deleteProperty(document, 'fullscreenElement')
         if (originalExitFullscreen) Object.defineProperty(document, 'exitFullscreen', originalExitFullscreen)
         else Reflect.deleteProperty(document, 'exitFullscreen')
         if (originalRequestFullscreen) Object.defineProperty(HTMLElement.prototype, 'requestFullscreen', originalRequestFullscreen)
         else Reflect.deleteProperty(HTMLElement.prototype, 'requestFullscreen')
      }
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
