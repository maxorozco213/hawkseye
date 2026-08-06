interface CatalogResponse {
	photos: Array<{ key: string; url: string }>;
}

let catalogPromise: Promise<ReadonlyMap<string, string>> | undefined;

export function loadPhotoCatalog() {
	if (!catalogPromise) {
		catalogPromise = fetch('/api/v1/photos', { cache: 'force-cache' })
			.then((response) => {
				if (!response.ok) throw new Error(`photo catalog: ${response.status}`);
				return response.json() as Promise<CatalogResponse>;
			})
			.then(({ photos }) => new Map(photos.map((photo) => [photo.key, photo.url])));
	}

	return catalogPromise;
}
