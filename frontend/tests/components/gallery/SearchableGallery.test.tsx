import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GalleryImage } from '../../../src/components/gallery/Gallery';
import { SearchableGallery } from '../../../src/components/gallery/SearchableGallery';

const { fetchNextGalleryPage } = vi.hoisted(() => ({
   fetchNextGalleryPage: vi.fn(),
}));

vi.mock('lib/photoImages', () => ({ fetchNextGalleryPage }));
vi.mock('../../../src/components/gallery/Gallery', () => ({
   Gallery: ({ images }: { images: GalleryImage[]; }) => (
      <ul aria-label="Gallery results">
         {images.map((image) => (
            <li key={image.src}>{image.alt}</li>
         ))}
      </ul>
   ),
}));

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
];

let triggerIntersection = (_isIntersecting = true) => { };

describe.skip('SearchableGallery', () => {
   beforeEach(() => {
      fetchNextGalleryPage.mockReset();
      class MockIntersectionObserver {
         observe = vi.fn();
         disconnect = vi.fn();
         unobserve = vi.fn();
         takeRecords = vi.fn(() => []);
         root = null;
         rootMargin = '';
         thresholds: number[] = [];

         constructor(callback: IntersectionObserverCallback) {
            triggerIntersection = (isIntersecting = true) => {
               callback(
                  [{ isIntersecting } as IntersectionObserverEntry],
                  {} as IntersectionObserver
               );
            };
         }
      }
      vi.stubGlobal('IntersectionObserver', MockIntersectionObserver);
   });

   it('loads more photos when the pagination sentinel enters view', async () => {
      fetchNextGalleryPage.mockResolvedValue({
         images: [
            {
               src: '/forest.jpg',
               thumbSrc: '/forest-thumb.jpg',
               alt: 'Forest trail',
               width: 800,
               height: 600,
            },
         ],
         nextPageURL: undefined,
      });
      render(<SearchableGallery images={images} nextPageURL="/api/photos?page=2" />);

      expect(
         screen.queryByRole('button', { name: 'Load more photos' })
      ).not.toBeInTheDocument();
      triggerIntersection(false);
      expect(fetchNextGalleryPage).not.toHaveBeenCalled();
      triggerIntersection();

      expect(await screen.findByText('Forest trail')).toBeInTheDocument();
      expect(fetchNextGalleryPage).toHaveBeenCalledWith('/api/photos?page=2');
   });

   it('filters photos using multiple searchable fields', async () => {
      const user = userEvent.setup();
      render(<SearchableGallery images={images} />);

      await user.type(screen.getByRole('searchbox'), 'seattle x-t5');

      expect(screen.getByText('Seattle skyline at night')).toBeInTheDocument();
      expect(
         screen.queryByText('Mountain lake at sunrise')
      ).not.toBeInTheDocument();
   });

   it('shows the empty state when a search has no matches', async () => {
      const user = userEvent.setup();
      render(<SearchableGallery images={images} emptyMessage="Nothing here" />);

      await user.type(screen.getByRole('searchbox'), 'portrait');
      expect(screen.getByText('Nothing here')).toBeInTheDocument();
   });

   it('can defer results until the visitor starts searching', async () => {
      const user = userEvent.setup();
      render(<SearchableGallery images={images} showResultsInitially={false} />);

      expect(screen.queryByLabelText('Gallery results')).not.toBeInTheDocument();
      expect(screen.getByRole('searchbox')).toBeInTheDocument();

      await user.type(screen.getByRole('searchbox'), 'lake');
      expect(screen.getByLabelText('Gallery results')).toBeInTheDocument();
   });

   it('renders inserted sections after search and before photo results', () => {
      render(
         <SearchableGallery images={images} resultsHeading="Photos">
            <section aria-label="Child albums">
               <h2>Albums</h2>
            </section>
         </SearchableGallery>
      );

      const search = screen.getByRole('searchbox');
      const albums = screen.getByRole('heading', { name: 'Albums' });
      const photos = screen.getByRole('heading', { name: 'Photos' });

      expect(
         search.compareDocumentPosition(albums) & Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy();
      expect(
         albums.compareDocumentPosition(photos) & Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy();
      expect(screen.getByLabelText('Gallery results')).toBeInTheDocument();
   });
});
