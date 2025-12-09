import { ChevronLeftIcon } from 'components/icons/ChevronLeftIcon';
import { ChevronRightIcon } from 'components/icons/ChevronRightIcon';
import { CloseIcon } from 'components/icons/CloseIcon';
import { useCallback, useEffect, useRef, useState, type MouseEvent, type TouchEvent } from 'react';
import { createPortal } from 'react-dom';
import type { GalleryImage } from './Gallery';

interface LightboxProps {
	images: GalleryImage[];
	currentIndex: number;
	onClose: () => void;
	onNext: () => void;
	onPrev: () => void;
}

function LightboxContent({ images, currentIndex, onClose, onNext, onPrev }: LightboxProps) {
	const [isLoading, setIsLoading] = useState(true);
	const [isVisible, setIsVisible] = useState(false);
	const containerRef = useRef<HTMLDivElement>(null);
	const touchStartRef = useRef<{ x: number; y: number; } | null>(null);
	const touchMoveRef = useRef<{ x: number; y: number; } | null>(null);

	const currentImage = images[currentIndex];
	const hasPrev = currentIndex > 0;
	const hasNext = currentIndex < images.length - 1;

	// Animate in on mount
	useEffect(() => {
		requestAnimationFrame(() => {
			setIsVisible(true);
		});
	}, []);

	// Handle keyboard navigation
	useEffect(() => {
		const handleKeyDown = (e: KeyboardEvent) => {
			switch (e.key) {
				case 'Escape':
					onClose();
					break;
				case 'ArrowLeft':
					if (hasPrev) onPrev();
					break;
				case 'ArrowRight':
					if (hasNext) onNext();
					break;
			}
		};

		window.addEventListener('keydown', handleKeyDown);
		return () => window.removeEventListener('keydown', handleKeyDown);
	}, [onClose, onNext, onPrev, hasPrev, hasNext]);

	// Preload adjacent images
	useEffect(() => {
		const preloadImage = (src: string) => {
			const img = new Image();
			img.src = src;
		};

		if (hasPrev) {
			preloadImage(images[currentIndex - 1].src);
		}
		if (hasNext) {
			preloadImage(images[currentIndex + 1].src);
		}
	}, [currentIndex, images, hasPrev, hasNext]);

	// Reset loading state when image changes
	useEffect(() => {
		setIsLoading(true);
	}, [currentIndex]);

	const handleImageLoad = useCallback(() => {
		setIsLoading(false);
	}, []);
	const handleImageError = useCallback(() => {
		setIsLoading(false);
		onClose();
	}, [onClose]);

	// Touch gesture handling
	const handleTouchStart = useCallback((e: TouchEvent<HTMLDivElement>) => {
		const touch = e.touches[0];
		touchStartRef.current = { x: touch.clientX, y: touch.clientY };
		touchMoveRef.current = null;
	}, []);

	const handleTouchMove = useCallback((e: TouchEvent<HTMLDivElement>) => {
		const touch = e.touches[0];
		touchMoveRef.current = { x: touch.clientX, y: touch.clientY };
	}, []);

	const handleTouchEnd = useCallback(() => {
		if (!touchStartRef.current || !touchMoveRef.current) {
			touchStartRef.current = null;
			touchMoveRef.current = null;
			return;
		}

		const deltaX = touchMoveRef.current.x - touchStartRef.current.x;
		const deltaY = touchMoveRef.current.y - touchStartRef.current.y;
		const minSwipeDistance = 50;

		// Horizontal swipe (navigation)
		if (Math.abs(deltaX) > Math.abs(deltaY) && Math.abs(deltaX) > minSwipeDistance) {
			if (deltaX > 0 && hasPrev) {
				onPrev();
			} else if (deltaX < 0 && hasNext) {
				onNext();
			}
		}
		// Vertical swipe (close)
		else if (Math.abs(deltaY) > minSwipeDistance) {
			onClose();
		}

		touchStartRef.current = null;
		touchMoveRef.current = null;
	}, [hasPrev, hasNext, onPrev, onNext, onClose]);

	// Handle click outside image to close
	const handleBackdropClick = useCallback((e: MouseEvent<HTMLDivElement>) => {
		if (e.target === containerRef.current) {
			onClose();
		}
	}, [onClose]);

	return (
		<div
			className={`lightbox ${isVisible ? 'is-open' : ''}`}
			role="dialog"
			aria-modal="true"
			aria-label="Image lightbox"
		>
			<div
				ref={containerRef}
				className="lightbox__content"
				onClick={handleBackdropClick}
				onTouchStart={handleTouchStart}
				onTouchMove={handleTouchMove}
				onTouchEnd={handleTouchEnd}
			>
				{/* Close button */}
				<button
					className="lightbox__close"
					onClick={onClose}
					aria-label="Close lightbox"
					type="button"
				>
					<CloseIcon />
				</button>

				{/* Previous button */}
				<button
					className="lightbox__nav lightbox__nav--prev"
					onClick={onPrev}
					disabled={!hasPrev}
					aria-label="Previous image"
					type="button"
				>
					<ChevronLeftIcon />
				</button>

				{/* Loading indicator */}
				{isLoading && <div className="lightbox__loader" aria-label="Loading image" />}

				{/* Main image */}
				<img
					className="lightbox__image"
					src={currentImage.src}
					alt={currentImage.alt}
					onLoad={handleImageLoad}
					onError={handleImageError}
					style={{ opacity: isLoading ? 0 : 1, transition: 'opacity 200ms ease' }}
					draggable={false}
				/>

				{/* Next button */}
				<button
					className="lightbox__nav lightbox__nav--next"
					onClick={onNext}
					disabled={!hasNext}
					aria-label="Next image"
					type="button"
				>
					<ChevronRightIcon />
				</button>

				{/* Counter */}
				<div className="lightbox__counter" aria-live="polite">
					{currentIndex + 1} / {images.length}
				</div>
			</div>
		</div>
	);
}

export function Lightbox(props: LightboxProps) {
	const [mounted, setMounted] = useState(false);

	useEffect(() => {
		setMounted(true);
	}, []);

	if (!props.images.length || props.currentIndex < 0 || props.currentIndex >= props.images.length) {
		props.onClose();
		return null;
	}

	if (!mounted) {
		return null;
	}

	return createPortal(
		<LightboxContent {...props} />,
		document.body
	);
}
