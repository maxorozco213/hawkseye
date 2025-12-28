import { glob } from 'astro/loaders';
import { defineCollection, z } from 'astro:content';

const albums = defineCollection({
  loader: glob({ pattern: '**/index.md', base: './src/content/albums' }),
  schema: ({ image }) =>
    z.object({
      title: z.string(),
      description: z.string().optional(),
      date: z.coerce.date(),
      endDate: z.coerce.date().optional(),
      location: z.string().optional(),
      // Use string instead of image() so missing/broken symlinks don't fail the build.
      cover: z.string().optional(),
      featured: z.boolean().default(false),
    }),
});

const featured = defineCollection({
  loader: glob({ pattern: 'index.md', base: './src/content/featured' }),
  schema: z.object({
    title: z.string(),
    subtitle: z.string().optional(),
  }),
});

export const collections = { albums, featured };
