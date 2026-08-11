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
import { loadPhotoCatalog } from 'lib/photoCatalog';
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
}

interface GalleryLayout {
	columnCount: number;
	maxWidth: number;
}

const MAX_GALLERY_COLUMN_WIDTH = 360;

function applyCatalogURLs(
	images: GalleryImage[],
	urls: ReadonlyMap<string, string>
) {
	return images.map((image) => {
		const catalogURL = image.key ? urls.get(image.key) : undefined;
		return catalogURL && catalogURL !== image.src
			? { ...image, src: catalogURL }
			: image;
	});
}

export function Gallery({ images }: GalleryProps) {
	const [visibleImages, setVisibleImages] = useState<GalleryImage[]>(images);
	const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
	const [galleryLayout, setGalleryLayout] = useState<GalleryLayout | null>(
		images.length === 1
			? { columnCount: 1, maxWidth: MAX_GALLERY_COLUMN_WIDTH }
			: null
	);
	const galleryWrapperRef = useRef<HTMLDivElement | null>(null);
	const galleryRef = useRef<HTMLDivElement | null>(null);
	const thumbnailRefs = useRef<(HTMLDivElement | null)[]>([]);
	const lightboxTriggerRef = useRef<HTMLDivElement | null>(null);
	const catalogURLs = useRef<ReadonlyMap<string, string>>(new Map());

	// Reset visible images and close lightbox if the source data changes
	useEffect(() => {
		setVisibleImages(applyCatalogURLs(images, catalogURLs.current));
		setLightboxIndex(null);
	}, [images]);

	// Resolve full-size URLs from the live Go/Postgres catalog. Astro thumbnail
	// URLs remain untouched and continue to be served by the frontend.
	useEffect(() => {
		let active = true;
		loadPhotoCatalog()
			.then((urls) => {
				if (!active) return;
				catalogURLs.current = urls;
				setVisibleImages((current) => applyCatalogURLs(current, urls));
			})
			.catch(() => undefined);

		return () => {
			active = false;
		};
	}, []);

	// Apply scroll locking after the lightbox render, outside the click event's critical path.
	useEffect(() => {
		document.body.classList.toggle('lightbox-open', lightboxIndex !== null);
	}, [lightboxIndex]);

	useEffect(() => () => {
		document.body.classList.remove('lightbox-open');
	}, []);

	// Keep the masonry block no wider than the number of columns its content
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
		const preferredColumnWidth = parseFloat(galleryStyles.columnWidth) || 220;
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
		const maxWidth =
			columnCount * MAX_GALLERY_COLUMN_WIDTH +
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
