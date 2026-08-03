import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Lightbox } from './Lightbox';

export interface GalleryImage {
	key?: string;
	src: string;
	thumbSrc: string;
	alt: string;
	title?: string;
	width: number;
	height: number;
	srcSet?: string;
	sizes?: string;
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

export function Gallery({ images }: GalleryProps) {
	const [visibleImages, setVisibleImages] = useState<GalleryImage[]>(images);
	const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
	const thumbnailRefs = useRef<(HTMLDivElement | null)[]>([]);
	const lightboxTriggerRef = useRef<HTMLDivElement | null>(null);
	const preloadedImageSources = useRef(new Set<string>());

	// Reset visible images and close lightbox if the source data changes
	useEffect(() => {
		setVisibleImages(images);
		setLightboxIndex(null);
	}, [images]);

	// Resolve full-size URLs from the live Go/Postgres catalog. Astro thumbnail
	// URLs remain untouched and continue to be served by the frontend.
	useEffect(() => {
		let active = true;
		fetch('/api/v1/photos')
			.then((response) => {
				if (!response.ok) throw new Error(`photo catalog: ${response.status}`);
				return response.json() as Promise<{
					photos: Array<{ key: string; url: string }>;
				}>;
			})
			.then(({ photos }) => {
				if (!active) return;
				const urls = new Map(photos.map((photo) => [photo.key, photo.url]));
				setVisibleImages((current) =>
					current.map((image) => ({
						...image,
						src: (image.key && urls.get(image.key)) || image.src,
					}))
				);
			})
			.catch(() => undefined);

		return () => {
			active = false;
		};
	}, [images]);

	// Apply scroll locking after the lightbox render, outside the click event's critical path.
	useEffect(() => {
		document.body.classList.toggle('lightbox-open', lightboxIndex !== null);
	}, [lightboxIndex]);

	useEffect(() => () => {
		document.body.classList.remove('lightbox-open');
	}, []);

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

	const preloadFullImage = useCallback((src: string) => {
		if (preloadedImageSources.current.has(src)) return;

		preloadedImageSources.current.add(src);
		const image = new Image();
		image.decoding = 'async';
		image.src = src;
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
				onPointerEnter={() => preloadFullImage(image.src)}
				onPointerDown={() => preloadFullImage(image.src)}
				onFocus={() => preloadFullImage(image.src)}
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
					srcSet={image.srcSet}
					sizes={image.sizes || '(max-width: 639px) 100vw, (max-width: 1023px) 50vw, (max-width: 1279px) 33vw, (max-width: 1599px) 25vw, 20vw'}
					alt={image.alt}
					width={image.width}
					height={image.height}
					loading="lazy"
					decoding="async"
					onError={() => handleImageError(index)}
				/>
			</div>
		)),
		[handleImageError, openLightbox, preloadFullImage, visibleImages]
	);

	return (
		<>
			<div className="gallery-wrapper">
				<div className="gallery">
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
