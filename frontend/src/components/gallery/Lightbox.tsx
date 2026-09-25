import { ChevronLeftIcon } from 'components/icons/ChevronLeftIcon';
import { ChevronRightIcon } from 'components/icons/ChevronRightIcon';
import { CloseIcon } from 'components/icons/CloseIcon';
import { preloadImage } from 'lib/imagePreload';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type TouchEvent } from 'react';
import { createPortal } from 'react-dom';
import type { GalleryImage } from './Gallery';

interface Props {
   images: GalleryImage[];
   currentIndex: number;
   getThumbnailElement: (index: number) => HTMLDivElement | null;
   onClose: () => void;
   onNext: () => void;
   onPrev: () => void;
}

const TRANSITION_DURATION = 360;
const CONTROLS_HIDE_DELAY = 3000;

function invertedTransform(source: DOMRect, target: DOMRect) {
   return `translate(${source.left - target.left}px, ${source.top - target.top}px) scale(${source.width / target.width}, ${source.height / target.height})`;
}

export function albumLabel(albumPath?: string) {
   const name = albumPath?.split('/').filter(Boolean).at(-1);
   if (!name) return undefined;

   return name
      .split('-')
      .filter(Boolean)
      .map((part) => part.length <= 2 ? part.toUpperCase() : `${part[0].toUpperCase()}${part.slice(1)}`)
      .join(' ');
}

function immediateAlbumPath(albums?: string[]) {
   return albums?.reduce<string | undefined>((deepest, album) => {
      const depth = album.split('/').filter(Boolean).length;
      const deepestDepth = deepest?.split('/').filter(Boolean).length ?? 0;
      return depth > deepestDepth ? album : deepest;
   }, undefined);
}

function LightboxContent({ images, currentIndex, getThumbnailElement, onClose, onNext, onPrev }: Props) {
   const [loadedSrc, setLoadedSrc] = useState<string | null>(null);
   const [isVisible, setIsVisible] = useState(false);
   const [isTransitionComplete, setIsTransitionComplete] = useState(false);
   const [isClosing, setIsClosing] = useState(false);
   const containerRef = useRef<HTMLDivElement>(null);
   const imageRef = useRef<HTMLImageElement>(null);
   const transitionImageRef = useRef<HTMLImageElement>(null);
   const openingAnimationRef = useRef<Animation | null>(null);
   const hasAnimatedInRef = useRef(false);
   const closingRef = useRef(false);
   const closeFinishedRef = useRef(false);
   const closeTimerRef = useRef<number | null>(null);
   const touchStartRef = useRef<{ x: number; y: number; } | null>(null);
   const touchMoveRef = useRef<{ x: number; y: number; } | null>(null);

   const [controlsHidden, setControlsHidden] = useState(false);
   const controlsTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
   const showControls = useCallback(() => {
      setControlsHidden(false);
      clearTimeout(controlsTimerRef.current);
      controlsTimerRef.current = setTimeout(() => setControlsHidden(true), CONTROLS_HIDE_DELAY);
   }, []);

   const currentImage = images[currentIndex];
   const isLoading = loadedSrc !== currentImage.src;
   const aspectRatio =
      currentImage.width > 0 && currentImage.height > 0
         ? currentImage.width / currentImage.height
         : 1;
   const hasPrev = currentIndex > 0;
   const hasNext = currentIndex < images.length - 1;
   const currentAlbum = albumLabel(immediateAlbumPath(currentImage.albums));

   useEffect(() => {
      showControls();
      return () => clearTimeout(controlsTimerRef.current);
   }, [currentIndex, showControls]);

   // Animate a thumbnail copy into the full-size image position.
   useLayoutEffect(() => {
      const transitionImage = transitionImageRef.current;
      const targetImage = imageRef.current;
      const thumbnail = getThumbnailElement(currentIndex);
      const sourceImage = thumbnail?.querySelector('img');

      if (!transitionImage || !targetImage) return;

      const target = targetImage.getBoundingClientRect();
      transitionImage.style.left = `${target.left}px`;
      transitionImage.style.top = `${target.top}px`;
      transitionImage.style.width = `${target.width}px`;
      transitionImage.style.height = `${target.height}px`;

      const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (hasAnimatedInRef.current) {
         setIsTransitionComplete(true);
         return;
      }

      hasAnimatedInRef.current = true;
      if (!thumbnail || !sourceImage || reducedMotion || !target.width || !target.height) {
         setIsTransitionComplete(true);
         setIsVisible(true);
         return;
      }

      const source = sourceImage.getBoundingClientRect();
      const sourceRadius = getComputedStyle(thumbnail).borderRadius;
      const targetRadius = getComputedStyle(targetImage).borderRadius;

      openingAnimationRef.current = transitionImage.animate(
         [
            {
               transform: invertedTransform(source, target),
               borderRadius: sourceRadius,
            },
            { transform: 'none', borderRadius: targetRadius },
         ],
         {
            duration: TRANSITION_DURATION,
            easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
            fill: 'both',
         }
      );

      setIsVisible(true);
      openingAnimationRef.current.finished
         .then(() => setIsTransitionComplete(true))
         .catch(() => undefined);

      return () => openingAnimationRef.current?.cancel();
   }, [currentIndex, getThumbnailElement]);

   // Keep the transition layer aligned after viewport resize or orientation changes.
   useEffect(() => {
      const syncToViewport = () => {
         if (closingRef.current) return;

         const transitionImage = transitionImageRef.current;
         const targetImage = imageRef.current;
         if (!transitionImage || !targetImage) return;

         openingAnimationRef.current?.cancel();
         const target = targetImage.getBoundingClientRect();
         transitionImage.style.left = `${target.left}px`;
         transitionImage.style.top = `${target.top}px`;
         transitionImage.style.width = `${target.width}px`;
         transitionImage.style.height = `${target.height}px`;
         transitionImage.style.transform = 'none';
         setIsTransitionComplete(true);
      };

      window.addEventListener('resize', syncToViewport);
      window.visualViewport?.addEventListener('resize', syncToViewport);

      return () => {
         window.removeEventListener('resize', syncToViewport);
         window.visualViewport?.removeEventListener('resize', syncToViewport);
      };
   }, [currentIndex]);

   const finishClose = useCallback(() => {
      if (closeFinishedRef.current) return;
      closeFinishedRef.current = true;

      if (closeTimerRef.current !== null) {
         window.clearTimeout(closeTimerRef.current);
         closeTimerRef.current = null;
      }
      onClose();
   }, [onClose]);

   const requestClose = useCallback(() => {
      if (closingRef.current) return;
      closingRef.current = true;
      setIsClosing(true);
      setIsVisible(false);

      const transitionImage = transitionImageRef.current;
      const targetImage = imageRef.current;
      const thumbnail = getThumbnailElement(currentIndex);
      const destinationImage = thumbnail?.querySelector('img');
      const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

      if (reducedMotion) {
         finishClose();
         return;
      }

      if (!transitionImage || !targetImage || !thumbnail || !destinationImage) {
         closeTimerRef.current = window.setTimeout(finishClose, 200);
         return;
      }

      const source = transitionImage.getBoundingClientRect();
      openingAnimationRef.current?.cancel();
      const destination = destinationImage.getBoundingClientRect();
      const sourceRadius = getComputedStyle(targetImage).borderRadius;
      const destinationRadius = getComputedStyle(thumbnail).borderRadius;

      transitionImage.style.left = `${source.left}px`;
      transitionImage.style.top = `${source.top}px`;
      transitionImage.style.width = `${source.width}px`;
      transitionImage.style.height = `${source.height}px`;
      transitionImage.style.opacity = '1';

      const animation = transitionImage.animate(
         [
            { transform: 'none', borderRadius: sourceRadius },
            {
               transform: invertedTransform(destination, source),
               borderRadius: destinationRadius,
            },
         ],
         {
            duration: TRANSITION_DURATION,
            easing: 'cubic-bezier(0.4, 0, 0.2, 1)',
            fill: 'forwards',
         }
      );

      closeTimerRef.current = window.setTimeout(finishClose, TRANSITION_DURATION + 100);
      animation.finished.then(finishClose).catch(() => undefined);
   }, [currentIndex, finishClose, getThumbnailElement]);

   useEffect(() => {
      return () => {
         if (closeTimerRef.current !== null) {
            window.clearTimeout(closeTimerRef.current);
         }
      };
   }, []);

   // Handle keyboard navigation
   useEffect(() => {
      const handleKeyDown = (e: KeyboardEvent) => {
         switch (e.key) {
            case 'Escape':
               requestClose();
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
   }, [requestClose, onNext, onPrev, hasPrev, hasNext]);

   // Preload adjacent images
   useEffect(() => {
      if (hasPrev) {
         preloadImage(images[currentIndex - 1].src);
      }
      if (hasNext) {
         preloadImage(images[currentIndex + 1].src);
      }
   }, [currentIndex, images, hasPrev, hasNext]);

   const handleImageLoad = useCallback(() => {
      setLoadedSrc(currentImage.src);
   }, [currentImage.src]);
   const handleImageError = useCallback(() => {
      requestClose();
   }, [requestClose]);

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
         requestClose();
      }

      touchStartRef.current = null;
      touchMoveRef.current = null;
   }, [hasPrev, hasNext, onPrev, onNext, requestClose]);

   // Handle click outside image to close
   const handleBackdropClick = useCallback((e: MouseEvent<HTMLDivElement>) => {
      if (e.target === containerRef.current) {
         requestClose();
      }
   }, [requestClose]);

   return (
      <div
         className={`lightbox ${isVisible ? 'is-open' : ''} ${controlsHidden ? 'is-controls-hidden' : ''}`}
         onClickCapture={showControls}
         onPointerMove={showControls}
         onFocusCapture={showControls}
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
               onClick={requestClose}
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
               ref={imageRef}
               className="lightbox__image"
               src={currentImage.src}
               alt={currentImage.alt}
               width={currentImage.width}
               height={currentImage.height}
               loading="eager"
               decoding="async"
               fetchPriority="high"
               onLoad={handleImageLoad}
               onError={handleImageError}
               style={{
                  width: `min(100vw, ${aspectRatio * 100}dvh)`,
                  height: `min(100dvh, ${100 / aspectRatio}vw)`,
                  opacity: isLoading || isClosing ? 0 : 1,
               }}
               draggable={false}
            />

            {/* Thumbnail copy used for the expand and collapse transition */}
            <img
               ref={transitionImageRef}
               className="lightbox__transition-image"
               src={currentImage.thumbSrc}
               alt=""
               aria-hidden="true"
               style={{ opacity: isClosing || !isTransitionComplete || isLoading ? 1 : 0 }}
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

            {currentAlbum && (
               <div
                  className="lightbox__album"
                  style={{ top: `max(calc(50% - min(50dvh, ${50 / aspectRatio}vw) + var(--space-sm)), env(safe-area-inset-top))` }}
               >
                  {currentAlbum}
               </div>
            )}
         </div>
      </div>
   );
}

export function Lightbox(props: Props) {
   if (!props.images.length || props.currentIndex < 0 || props.currentIndex >= props.images.length) {
      return null;
   }

   if (typeof document === 'undefined') {
      return null;
   }

   return createPortal(
      <LightboxContent {...props} />,
      document.body
   );
}
