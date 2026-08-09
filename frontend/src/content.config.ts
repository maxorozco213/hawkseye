import { glob } from 'astro/loaders';
import { defineCollection, z } from 'astro:content';

const albums = defineCollection({
  loader: glob({ pattern: '**/index.md', base: './src/content/albums' }),
  schema: z.object({
    title: z.string(),
    description: z.string().optional(),
    date: z.coerce.date(),
    endDate: z.coerce.date().optional(),
    location: z.string().optional(),
    // Use string instead of image() so missing/broken symlinks don't fail the build.
    cover: z.string().optional(),
    tags: z.array(z.string()).default([]),
    parent: z.string().optional(),
    path: z.array(z.string()).default([]),
    depth: z.number().int().nonnegative().default(0),
    photoCount: z.number().int().nonnegative().default(0),
    source: z.enum(['filesystem', 'tag']).optional(),
    featured: z.boolean().default(false),
    generatedBy: z.string().optional(),
  }),
});

const photos = defineCollection({
  loader: glob({ pattern: '**/index.json', base: './src/content/photos' }),
  schema: z.object({
    title: z.string(),
    alt: z.string(),
    date: z.coerce.date().optional(),
    location: z.string().optional(),
    type: z.string().optional(),
    tags: z.array(z.string()).default([]),
    albums: z.array(z.string()).default([]),
    directAlbums: z.array(z.string()).default([]),
    featured: z.boolean().default(false),
    metadata: z
      .record(z.union([z.string(), z.array(z.string())]))
      .default({}),
    image: z.string(),
    storageKey: z.string().optional(),
    fullImage: z.string().optional(),
  }),
});

const featured = defineCollection({
  loader: glob({ pattern: 'index.md', base: './src/content/featured' }),
  schema: z.object({
    title: z.string(),
    subtitle: z.string().optional(),
    // Optional curated photo IDs/storage keys. When omitted, photo sidecar
    // metadata and the imports/featured folder continue to control the page.
    photos: z.array(z.string()).default([]),
  }),
});

export const collections = { albums, featured, photos };
