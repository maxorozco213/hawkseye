import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { GalleryImage } from './Gallery'
import { SearchableGallery } from './SearchableGallery'

vi.mock('./Gallery', () => ({
   Gallery: ({ images }: { images: GalleryImage[] }) => (
      <ul aria-label="Gallery results">
         {images.map((image) => (
            <li key={image.src}>{image.alt}</li>
         ))}
      </ul>
   ),
}))

const images: GalleryImage[] = [
   {
      src: '/seattle.jpg',
      thumbSrc: '/seattle-thumb.jpg',
      alt: 'Seattle skyline at night',
      title: 'City Lights',
      width: 800,
      height: 600,
      tags: ['night'],
      albums: ['washington'],
      location: 'Seattle',
      type: 'street',
      metadata: { camera: 'X-T5' },
   },
   {
      src: '/lake.jpg',
      thumbSrc: '/lake-thumb.jpg',
      alt: 'Mountain lake at sunrise',
      width: 800,
      height: 600,
      tags: ['hiking'],
      albums: ['cascades'],
      location: 'Granite Falls',
      type: 'landscape',
   },
]

describe('SearchableGallery', () => {
   it('filters photos using multiple searchable fields', async () => {
      const user = userEvent.setup()
      render(<SearchableGallery images={images} />)

      await user.type(screen.getByRole('searchbox'), 'seattle x-t5')

      expect(screen.getByText('Seattle skyline at night')).toBeInTheDocument()
      expect(
         screen.queryByText('Mountain lake at sunrise')
      ).not.toBeInTheDocument()
      expect(screen.getByText('1 of 2 photos')).toBeInTheDocument()
   })

   it('toggles exact facets and shows the empty state', async () => {
      const user = userEvent.setup()
      render(<SearchableGallery images={images} emptyMessage="Nothing here" />)

      await user.click(screen.getByRole('button', { name: '#hiking' }))
      expect(screen.getByText('Mountain lake at sunrise')).toBeInTheDocument()
      expect(
         screen.queryByText('Seattle skyline at night')
      ).not.toBeInTheDocument()

      await user.type(screen.getByRole('searchbox'), 'portrait')
      expect(screen.getByText('Nothing here')).toBeInTheDocument()
   })

   it('can defer results until the visitor starts searching', async () => {
      const user = userEvent.setup()
      render(<SearchableGallery images={images} showResultsInitially={false} />)

      expect(screen.queryByLabelText('Gallery results')).not.toBeInTheDocument()
      expect(screen.getByText('2 searchable photos')).toBeInTheDocument()

      await user.type(screen.getByRole('searchbox'), 'lake')
      expect(screen.getByLabelText('Gallery results')).toBeInTheDocument()
   })
})
