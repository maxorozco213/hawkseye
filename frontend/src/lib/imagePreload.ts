const requestedImages = new Set<string>();
const inFlightImages = new Map<string, HTMLImageElement>();

export function preloadImage(src: string) {
	if (typeof Image === 'undefined' || !src || requestedImages.has(src)) return;

	requestedImages.add(src);

	const image = new Image();
	image.decoding = 'async';
	inFlightImages.set(src, image);

	image.addEventListener('load', () => {
		inFlightImages.delete(src);
	}, { once: true });
	image.addEventListener('error', () => {
		inFlightImages.delete(src);
		requestedImages.delete(src);
	}, { once: true });

	image.src = src;
}
