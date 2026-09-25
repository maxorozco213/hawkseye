import { preloadImage } from 'lib/imagePreload';
import { fetchNextGalleryPage } from 'lib/photoImages';
import {
   useCallback,
   useEffect,
   useMemo,
   useRef,
   useState,
   type CSSProperties,
   type KeyboardEvent,
} from 'react';
import { Lightbox } from './Lightbox';

export interface GalleryImage {
   key?: string;
   src: string;
   thumbSrc: string;
   alt: string;
   title?: string;
   width: number;
   height: number;
   tags?: string[];
   albums?: string[];
   location?: string;
   date?: string;
   type?: string;
   metadata?: Record<string, string | string[]>;
}

interface GalleryProps {
   images: GalleryImage[];
   nextPageURL?: string;
}

interface GalleryLayout {
   columnCount: number;
   maxWidth: number;
   width: number;
   gap: number;
}

interface MasonryLayout {
   height: number;
   items: Array<{ left: number; top: number; width: number; height: number; }>;
}

const MOBILE_MAX_GALLERY_COLUMN_WIDTH = 360;
const DESKTOP_MAX_GALLERY_COLUMN_WIDTH = 480;
const MIN_GALLERY_COLUMN_WIDTH = 260;

export function calculateMasonryLayout(
   images: GalleryImage[],
   columnCount: number,
   width: number,
   gap: number
): MasonryLayout {
   const safeColumnCount = Math.max(1, columnCount);
   const columnWidth =
      (width - Math.max(0, safeColumnCount - 1) * gap) / safeColumnCount;
   const columnHeights = Array.from({ length: safeColumnCount }, () => 0);
   const items = images.map((image) => {
      const shortestHeight = Math.min(...columnHeights);
      const column = columnHeights.indexOf(shortestHeight);
      const height =
         image.width > 0 && image.height > 0
            ? columnWidth * (image.height / image.width)
            : columnWidth;
      const item = {
         left: column * (columnWidth + gap),
         top: shortestHeight,
         width: columnWidth,
         height,
      };

      columnHeights[column] += height + gap;
      return item;
   });

   return {
      height: Math.max(0, ...columnHeights) - (items.length ? gap : 0),
      items,
   };
}

export function Gallery({ images, nextPageURL: initialNextPageURL }: GalleryProps) {
   const [visibleImages, setVisibleImages] = useState<GalleryImage[]>(images);
   const [nextPageURL, setNextPageURL] = useState(initialNextPageURL);
   const [loadingNextPage, setLoadingNextPage] = useState(false);
   const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
   const [galleryLayout, setGalleryLayout] = useState<GalleryLayout | null>(null);
   const galleryWrapperRef = useRef<HTMLDivElement | null>(null);
   const galleryRef = useRef<HTMLDivElement | null>(null);
   const paginationRef = useRef<HTMLDivElement | null>(null);
   const thumbnailRefs = useRef<(HTMLDivElement | null)[]>([]);
   const lightboxTriggerRef = useRef<HTMLDivElement | null>(null);
   const previousImagesRef = useRef(images);
   
   // Sync source data without losing an open photo when pagination appends items.
   useEffect(() => {
      const previousImages = previousImagesRef.current;
      setVisibleImages(images);
      setNextPageURL(initialNextPageURL);
      setLightboxIndex((current) => {
         if (current === null) return null;

         const selectedImage = previousImages[current];
         const nextIndex = selectedImage
            ? images.findIndex((image) => image.src === selectedImage.src)
            : -1;
         return nextIndex >= 0 ? nextIndex : null;
      });
      previousImagesRef.current = images;
   }, [images, initialNextPageURL]);

   // Apply scroll locking after the lightbox render, outside the click event's critical path.
   useEffect(() => {
      document.body.classList.toggle('lightbox-open', lightboxIndex !== null);
   }, [lightboxIndex]);

   useEffect(() => () => {
      document.body.classList.remove('lightbox-open');
   }, []);

   // Keep the gallery block no wider than the number of columns its content
   // needs, so a small gallery is centered like the album grid and grows from
   // the middle as more photos are added.
   const updateGalleryLayout = useCallback((preserveColumnCount = false) => {
      const wrapper = galleryWrapperRef.current;
      const gallery = galleryRef.current;

      if (!wrapper || !gallery || typeof window === 'undefined') return;

      const wrapperStyles = window.getComputedStyle(wrapper);
      const galleryStyles = window.getComputedStyle(gallery);
      const horizontalPadding =
         (parseFloat(wrapperStyles.paddingLeft) || 0) +
         (parseFloat(wrapperStyles.paddingRight) || 0);
      const availableWidth = Math.max(0, wrapper.clientWidth - horizontalPadding);
      const gap = parseFloat(galleryStyles.columnGap) || 0;
      const preferredColumnWidth =
         parseFloat(galleryStyles.columnWidth) || MIN_GALLERY_COLUMN_WIDTH;
      const isMobile =
         window.matchMedia?.('(max-width: 639px)').matches ??
         window.innerWidth <= 639;
      const maxColumns = isMobile
         ? 2
         : Math.max(
            1,
            Math.floor(
               (availableWidth + gap) / (preferredColumnWidth + gap)
            )
         );
      const desiredColumnCount = Math.min(
         Math.max(visibleImages.length, 1),
         maxColumns
      );
      const maxColumnWidth = isMobile
         ? MOBILE_MAX_GALLERY_COLUMN_WIDTH
         : DESKTOP_MAX_GALLERY_COLUMN_WIDTH;

      setGalleryLayout((current) => {
         const canPreserveColumns =
            preserveColumnCount &&
            current &&
            current.columnCount <= maxColumns &&
            current.columnCount <= Math.max(visibleImages.length, 1);
         const columnCount = canPreserveColumns
            ? current.columnCount
            : desiredColumnCount;
         const maxWidth =
            columnCount * maxColumnWidth +
            Math.max(0, columnCount - 1) * gap;
         const width = Math.min(availableWidth, maxWidth);

         if (width <= 0) return current;
         return current?.columnCount === columnCount &&
            current.maxWidth === maxWidth &&
            current.width === width &&
            current.gap === gap
            ? current
            : { columnCount, maxWidth, width, gap };
      });
   }, [visibleImages.length]);

   useEffect(() => {
      updateGalleryLayout(true);

      const wrapper = galleryWrapperRef.current;
      if (!wrapper || typeof ResizeObserver === 'undefined') return;

      const observer = new ResizeObserver(() => updateGalleryLayout(false));
      observer.observe(wrapper);

      return () => observer.disconnect();
   }, [updateGalleryLayout]);

   const openLightbox = useCallback((index: number, trigger: HTMLDivElement) => {
      lightboxTriggerRef.current = trigger;
      setLightboxIndex(index);
   }, []);

   const closeLightbox = useCallback(() => {
      setLightboxIndex(null);

      requestAnimationFrame(() => {
         if (lightboxTriggerRef.current?.isConnected) {
            lightboxTriggerRef.current.focus();
         }
      });
   }, []);

   const getThumbnailElement = useCallback(
      (index: number) => thumbnailRefs.current[index],
      []
   );

   const goToNext = useCallback(() => {
      setLightboxIndex((current: number | null) => {
         if (current === null) return null;
         const nextIndex = current + 1;
         return nextIndex < visibleImages.length ? nextIndex : current;
      });
   }, [visibleImages.length]);

   const goToPrev = useCallback(() => {
      setLightboxIndex((current: number | null) => {
         if (current === null) return null;
         const prevIndex = current - 1;
         return prevIndex >= 0 ? prevIndex : current;
      });
   }, []);

   const handleImageError = useCallback((index: number) => {
      setVisibleImages((prev: GalleryImage[]) => {
         const next = prev.filter((_: GalleryImage, i: number) => i !== index);

         setLightboxIndex((current: number | null) => {
            if (current === null) return null;
            if (current === index) return null;
            if (current > index) return current - 1;
            if (current >= next.length) {
               return next.length ? next.length - 1 : null;
            }
            return current;
         });

         return next;
      });
   }, []);

   const loadNextPage = useCallback(async () => {
      if (!nextPageURL || loadingNextPage) return;
      setLoadingNextPage(true);
      try {
         const page = await fetchNextGalleryPage(nextPageURL);
         setVisibleImages((current) => [...current, ...page.images]);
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

   const masonryLayout = useMemo(
      () =>
         galleryLayout
            ? calculateMasonryLayout(
               visibleImages,
               galleryLayout.columnCount,
               galleryLayout.width,
               galleryLayout.gap
            )
            : null,
      [galleryLayout, visibleImages]
   );

   // Keep the large thumbnail grid out of the lightbox selection render path.
   const galleryItems = useMemo(
      () => visibleImages.map((image: GalleryImage, index: number) => (
         <div
            key={image.src}
            ref={(element) => {
               thumbnailRefs.current[index] = element;
            }}
            className="gallery-item"
            style={masonryLayout?.items[index]}
            onPointerEnter={() => preloadImage(image.src)}
            onPointerDown={() => preloadImage(image.src)}
            onFocus={() => preloadImage(image.src)}
            onClick={(event) => openLightbox(index, event.currentTarget)}
            onKeyDown={(e: KeyboardEvent<HTMLDivElement>) => {
               if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  openLightbox(index, e.currentTarget);
               }
            }}
            role="button"
            tabIndex={0}
            aria-label={`View ${image.alt}`}
         >
            <img
               src={image.thumbSrc}
               alt={image.alt}
               width={image.width}
               height={image.height}
               loading="lazy"
               decoding="async"
               onError={() => handleImageError(index)}
            />
         </div>
      )),
      [handleImageError, masonryLayout, openLightbox, visibleImages]
   );

   return (
      <>
         <div className="gallery-wrapper" ref={galleryWrapperRef}>
            <div
               className={`gallery ${masonryLayout ? 'gallery--positioned' : ''}`}
               ref={galleryRef}
               style={
                  galleryLayout
                     ? ({
                        '--gallery-column-count': galleryLayout.columnCount,
                        '--gallery-max-width': `${galleryLayout.maxWidth}px`,
                        height: masonryLayout?.height,
                     } as CSSProperties)
                     : undefined
               }
            >
               {galleryItems}
            </div>
         </div>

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

         {lightboxIndex !== null && visibleImages[lightboxIndex] && (
            <Lightbox
               images={visibleImages}
               currentIndex={lightboxIndex}
               getThumbnailElement={getThumbnailElement}
               onClose={closeLightbox}
               onNext={goToNext}
               onPrev={goToPrev}
            />
         )}
      </>
   );
}
