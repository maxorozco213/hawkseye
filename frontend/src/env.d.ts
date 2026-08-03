/// <reference types="astro/client" />

interface ImportMetaEnv {
	readonly PUBLIC_API_BASE_URL?: string;
	readonly PUBLIC_API_URL?: string;
	readonly PHOTO_STORAGE_API_URL?: string;
}

interface ImportMeta {
	readonly env: ImportMetaEnv;
}
