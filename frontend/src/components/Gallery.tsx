import { useCallback, useState } from 'preact/hooks';
import { Lightbox } from './Lightbox';

export interface GalleryImage {
	src: string;
	thumbSrc: string;
	alt: string;
	width: number;
	height: number;
	srcSet?: string;
	sizes?: string;
}

interface GalleryProps {
	images: GalleryImage[];
}

export function Gallery({ images }: GalleryProps) {
	const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);

	const openLightbox = useCallback((index: number) => {
		setLightboxIndex(index);
		document.body.classList.add('lightbox-open');
	}, []);

	const closeLightbox = useCallback(() => {
		setLightboxIndex(null);
		document.body.classList.remove('lightbox-open');
	}, []);

	const goToNext = useCallback(() => {
		if (lightboxIndex !== null && lightboxIndex < images.length - 1) {
			setLightboxIndex(lightboxIndex + 1);
		}
	}, [lightboxIndex, images.length]);

	const goToPrev = useCallback(() => {
		if (lightboxIndex !== null && lightboxIndex > 0) {
			setLightboxIndex(lightboxIndex - 1);
		}
	}, [lightboxIndex]);

	return (
		<>
			<div className="gallery-wrapper">
				<div className="gallery">
					{images.map((image, index) => (
						<div
							key={index}
							className="gallery-item"
							onClick={() => openLightbox(index)}
							onKeyDown={(e) => {
								if (e.key === 'Enter' || e.key === ' ') {
									e.preventDefault();
									openLightbox(index);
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
							/>
						</div>
					))}
				</div>
			</div>

			{lightboxIndex !== null && (
				<Lightbox
					images={images}
					currentIndex={lightboxIndex}
					onClose={closeLightbox}
					onNext={goToNext}
					onPrev={goToPrev}
				/>
			)}
		</>
	);
}
