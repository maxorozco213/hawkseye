import {
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
	type CSSProperties,
	type KeyboardEvent,
} from 'react';
import { preloadImage } from 'lib/imagePreload';
import { fetchNextGalleryPage } from 'lib/photoImages';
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
}

const MOBILE_MAX_GALLERY_COLUMN_WIDTH = 360;
const DESKTOP_MAX_GALLERY_COLUMN_WIDTH = 480;
const MIN_GALLERY_COLUMN_WIDTH = 260;

export function Gallery({ images, nextPageURL: initialNextPageURL }: GalleryProps) {
	const [visibleImages, setVisibleImages] = useState<GalleryImage[]>(images);
	const [nextPageURL, setNextPageURL] = useState(initialNextPageURL);
	const [loadingNextPage, setLoadingNextPage] = useState(false);
	const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
	const [galleryLayout, setGalleryLayout] = useState<GalleryLayout | null>(
		images.length === 1
			? { columnCount: 1, maxWidth: MOBILE_MAX_GALLERY_COLUMN_WIDTH }
			: null
	);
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
	const updateGalleryLayout = useCallback(() => {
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
		const columnCount = Math.min(
			Math.max(visibleImages.length, 1),
			maxColumns
		);
		const maxColumnWidth = isMobile
			? MOBILE_MAX_GALLERY_COLUMN_WIDTH
			: DESKTOP_MAX_GALLERY_COLUMN_WIDTH;
		const maxWidth =
			columnCount * maxColumnWidth +
			Math.max(0, columnCount - 1) * gap;

		setGalleryLayout((current) =>
			current?.columnCount === columnCount && current.maxWidth === maxWidth
				? current
				: { columnCount, maxWidth }
		);
	}, [visibleImages.length]);

	useEffect(() => {
		updateGalleryLayout();

		const wrapper = galleryWrapperRef.current;
		if (!wrapper || typeof ResizeObserver === 'undefined') return;

		const observer = new ResizeObserver(updateGalleryLayout);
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

	// Keep the large thumbnail grid out of the lightbox selection render path.
	const galleryItems = useMemo(
		() => visibleImages.map((image: GalleryImage, index: number) => (
			<div
				key={image.src}
				ref={(element) => {
					thumbnailRefs.current[index] = element;
				}}
				className="gallery-item"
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
		[handleImageError, openLightbox, visibleImages]
	);

	return (
		<>
			<div className="gallery-wrapper" ref={galleryWrapperRef}>
				<div
					className="gallery"
					ref={galleryRef}
					style={
						galleryLayout
							? ({
									'--gallery-column-count': galleryLayout.columnCount,
									'--gallery-max-width': `${galleryLayout.maxWidth}px`,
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
