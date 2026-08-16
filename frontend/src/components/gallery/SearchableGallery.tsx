import { fetchNextGalleryPage } from 'lib/photoImages';
import {
   useCallback,
   useEffect,
   useMemo,
   useRef,
   useState,
   type ReactNode,
} from 'react';
import { Gallery, type GalleryImage } from './Gallery';
import './SearchableGallery.css';

interface SearchableGalleryProps {
   images: GalleryImage[];
   emptyMessage?: string;
   showResultsInitially?: boolean;
   resultsHeading?: string;
   children?: ReactNode;
   nextPageURL?: string;
}

function searchableValues(image: GalleryImage): string[] {
   const metadata = Object.entries(image.metadata ?? {}).flatMap(
      ([key, value]) => {
         const values = Array.isArray(value) ? value : [value];
         return values.flatMap((entry) => [entry, `${key}:${entry}`]);
      }
   );

   return [
      image.title ?? '',
      image.alt,
      ...(image.tags ?? []),
      ...(image.albums ?? []),
      ...(image.albums ?? []).map((album) => `album:${album}`),
      image.location ?? '',
      image.location ? `location:${image.location}` : '',
      image.date ?? '',
      image.date ? `date:${image.date}` : '',
      image.type ?? '',
      image.type ? `type:${image.type}` : '',
      ...metadata,
   ].filter(Boolean);
}

export function SearchableGallery({
   images,
   emptyMessage = 'No photos match your search.',
   showResultsInitially = true,
   resultsHeading,
   children,
   nextPageURL: initialNextPageURL,
}: SearchableGalleryProps) {
   const [query, setQuery] = useState('');
   const [loadedImages, setLoadedImages] = useState(images);
   const [nextPageURL, setNextPageURL] = useState(initialNextPageURL);
   const [loadingNextPage, setLoadingNextPage] = useState(false);
   const paginationRef = useRef<HTMLDivElement | null>(null);

   useEffect(() => {
      setLoadedImages(images);
      setNextPageURL(initialNextPageURL);
   }, [images, initialNextPageURL]);

   const visibleImages = useMemo(() => {
      const terms = query
         .toLowerCase()
         .split(/\s+/)
         .map((term) => term.trim())
         .filter(Boolean);
      return loadedImages.filter((image) => {
         const values = searchableValues(image).map((value) =>
            value.toLowerCase()
         );
         const haystack = values.join(' ');
         const matchesQuery = terms.every((term) => haystack.includes(term));
         return matchesQuery;
      });
   }, [loadedImages, query]);
   
   const showResults = showResultsInitially || query.trim().length > 0;

   const loadNextPage = useCallback(async () => {
      if (!nextPageURL || loadingNextPage) return;
      setLoadingNextPage(true);
      try {
         const page = await fetchNextGalleryPage(nextPageURL);
         setLoadedImages((current) => [...current, ...page.images]);
         setNextPageURL(page.nextPageURL);
      } finally {
         setLoadingNextPage(false);
      }
   }, [loadingNextPage, nextPageURL]);

   useEffect(() => {
      const sentinel = paginationRef.current;
      if (
         !sentinel ||
         !nextPageURL ||
         typeof IntersectionObserver === 'undefined'
      ) {
         return;
      }

      const observer = new IntersectionObserver(
         (entries) => {
            if (entries.some((entry) => entry.isIntersecting)) {
               void loadNextPage();
            }
         },
         { rootMargin: '0px 0px 640px 0px' }
      );

      observer.observe(sentinel);
      return () => observer.disconnect();
   }, [loadNextPage, nextPageURL]);

   return (
      <section className="photo-browser" aria-label="Search photos">
         {/* <div className="photo-browser__controls">
            <label className="photo-browser__search">
               <span className="photo-browser__label">Search photos</span>
               <input
                  type="search"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
               placeholder="Tag, location, date, type…"
               />
            </label>
         </div> */}

         {children}

         {showResults ? (
            <section
               className="photo-browser__results"
               aria-label={resultsHeading ?? 'Photo results'}
            >
               {resultsHeading && (
                  <header className="photo-browser__section-header container">
                     <h2>{resultsHeading}</h2>
                  </header>
               )}

               {visibleImages.length > 0 ? (
                  <>
                     <Gallery images={visibleImages} />
                     {nextPageURL && (
                        <div
                           ref={paginationRef}
                           className="gallery-pagination"
                           aria-live="polite"
                           aria-busy={loadingNextPage}
                        >
                           {loadingNextPage && (
                              <span className="gallery-pagination__status" role="status">
                                 Loading more photos…
                              </span>
                           )}
                        </div>
                     )}
                  </>
               ) : (
                  <div className="empty-state">
                     <p>{emptyMessage}</p>
                  </div>
               )}
            </section>
         ) : null}
      </section>
   );
}
