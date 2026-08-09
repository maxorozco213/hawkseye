import { existsSync } from 'fs'
import {
   copyFile,
   mkdir,
   readFile,
   readdir,
   rm,
   stat,
   writeFile,
} from 'fs/promises'
import { dirname, join, relative, sep } from 'path'
import sharp from 'sharp'
import { logProgress, logScan } from './logging'
import { cleanList } from './photo-metadata'
import type { ExistingAlbum, GeneratedAlbum, GeneratedPhoto } from './types'

/** Generate the normalized WebP thumbnail consumed by the frontend. */
async function writeThumbnail(sourcePath: string, destination: string) {
   await sharp(sourcePath)
      .rotate()
      .resize({
         width: 1600,
         height: 1600,
         fit: 'inside',
         withoutEnlargement: true,
      })
      .webp({ quality: 86 })
      .toFile(destination)
}

/** Remove stale records and write changed thumbnails plus photo metadata. */
export async function writePhotos(
   contentDirectory: string,
   photos: GeneratedPhoto[],
   imageDirectory: string,
   photoIDsToWrite: ReadonlySet<string>
): Promise<GeneratedPhoto[]> {
   const photosDirectory = join(contentDirectory, 'photos')
   await mkdir(photosDirectory, { recursive: true })
   const activePhotoIDs = new Set(photos.map((photo) => photo.id))
   let removedPhotos = 0
   for (const entry of await readdir(photosDirectory, {
      withFileTypes: true,
   })) {
      if (!entry.isDirectory() || activePhotoIDs.has(entry.name)) continue
      await rm(join(photosDirectory, entry.name), {
         recursive: true,
         force: true,
      })
      removedPhotos += 1
   }
   if (removedPhotos > 0) {
      logScan(`Removed ${removedPhotos} stale generated photo(s)`)
   }

   const photosToWrite = photos.filter((photo) => photoIDsToWrite.has(photo.id))
   const omittedPhotoIDs = new Set<string>()
   let nextIndex = 0
   let completed = 0

   // Process thumbnail work from a shared queue with bounded concurrency.
   const writeNext = async () => {
      while (nextIndex < photosToWrite.length) {
         const photo = photosToWrite[nextIndex++]
         const photoDirectory = join(photosDirectory, photo.id)
         await mkdir(photoDirectory, { recursive: true })
         const destinationPath = join(photoDirectory, photo.image)
         const sourceDetails = await stat(photo.sourcePath)
         await writeThumbnail(photo.sourcePath, destinationPath)
         const sourceAfterThumbnail = await stat(photo.sourcePath)
         if (
            sourceDetails.size !== sourceAfterThumbnail.size ||
            sourceDetails.mtimeMs !== sourceAfterThumbnail.mtimeMs
         ) {
            console.warn(
               `Skipping photo that changed while creating its thumbnail: ${photo.sourcePath}`
            )
            omittedPhotoIDs.add(photo.id)
            await rm(photoDirectory, { recursive: true, force: true })
         }

         completed += 1
         logProgress(
            'Creating thumbnails',
            completed,
            photosToWrite.length,
            relative(imageDirectory, photo.sourcePath)
         )
      }
   }

   await Promise.all(
      Array.from({ length: Math.min(2, photosToWrite.length) }, writeNext)
   )
   const stablePhotos = photos.filter((photo) => !omittedPhotoIDs.has(photo.id))
   for (const photo of stablePhotos) {
      const { sourcePath: _, id: __, albumRefs: ___, ...photoData } = photo
      await writeFile(
         join(photosDirectory, photo.id, 'index.json'),
         `${JSON.stringify(photoData, null, 2)}\n`,
         'utf8'
      )
   }
   return stablePhotos
}

/** Extract a simple scalar value from generated album frontmatter. */
function readFrontmatterValue(frontmatter: string, key: string) {
   const match = frontmatter.match(new RegExp(`^${key}:\\s*(.+)$`, 'm'))
   return match?.[1]?.trim().replace(/^['"]|['"]$/g, '')
}

/** Read editable album fields so regeneration preserves user content. */
async function readExistingAlbum(indexPath: string): Promise<ExistingAlbum> {
   if (!existsSync(indexPath)) return {}

   const contents = await readFile(indexPath, 'utf8')
   const match = contents.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/)
   if (!match) return { body: contents }

   let tags: string[] | undefined
   const rawTags = readFrontmatterValue(match[1], 'tags')
   if (rawTags) {
      try {
         tags = cleanList(JSON.parse(rawTags))
      } catch {
         tags = undefined
      }
   }

   return {
      title: readFrontmatterValue(match[1], 'title'),
      description: readFrontmatterValue(match[1], 'description'),
      date: readFrontmatterValue(match[1], 'date'),
      tags,
      body: match[2],
   }
}

/** Return the most recent non-empty capture date in an album. */
function newestPhotoDate(photos: GeneratedPhoto[]) {
   return photos
      .map((photo) => photo.date)
      .filter((date): date is string => Boolean(date))
      .sort()
      .at(-1)
}

/** Rebuild album indexes, covers, hierarchy, and generated metadata. */
export async function writeAlbums(
   contentDirectory: string,
   photos: GeneratedPhoto[]
) {
   const albumsDirectory = join(contentDirectory, 'albums')
   await mkdir(albumsDirectory, { recursive: true })

   // Album indexes belong inside their album directories. Remove the legacy
   // root index so it cannot be loaded as an album by the content collection.
   await rm(join(albumsDirectory, 'index.md'), { force: true })

   const albumPhotos = new Map<string, GeneratedPhoto[]>()
   const albumRefs = new Map<string, GeneratedAlbum>()
   for (const photo of photos) {
      for (const album of photo.albumRefs) {
         if (!album.id.trim()) continue

         const entries = albumPhotos.get(album.id) ?? []
         entries.push(photo)
         albumPhotos.set(album.id, entries)
         albumRefs.set(album.id, album)
      }
   }

   const activeAlbums = new Set(albumPhotos.keys())
   // Walk nested album directories to find generated indexes that may be stale.
   const existingIndexes = async (directory: string): Promise<string[]> => {
      const entries = await readdir(directory, { withFileTypes: true })
      const indexes: string[] = []
      for (const entry of entries) {
         if (!entry.isDirectory()) continue
         const entryDirectory = join(directory, entry.name)
         const indexPath = join(entryDirectory, 'index.md')
         if (existsSync(indexPath)) indexes.push(indexPath)
         indexes.push(...(await existingIndexes(entryDirectory)))
      }
      return indexes
   }

   const generatedIndexes = (await existingIndexes(albumsDirectory)).sort(
      (left, right) => right.length - left.length
   )
   for (const indexPath of generatedIndexes) {
      if (!existsSync(indexPath)) continue
      const albumDirectory = dirname(indexPath)
      const album = relative(albumsDirectory, albumDirectory)
         .split(sep)
         .join('/')
      if (activeAlbums.has(album)) continue

      if (
         (await readFile(indexPath, 'utf8')).includes(
            'generatedBy: photo-library-scanner'
         )
      ) {
         await rm(albumDirectory, { recursive: true, force: true })
      }
   }

   let writtenAlbums = 0
   for (const [album, entries] of albumPhotos) {
      const albumRef = albumRefs.get(album)
      if (!albumRef) continue

      const albumDirectory = join(albumsDirectory, album)
      const imagesDirectory = join(albumDirectory, 'images')
      const indexPath = join(albumDirectory, 'index.md')
      const existing = await readExistingAlbum(indexPath)
      const coverPhoto = entries[0]
      const coverName = 'cover.webp'

      await rm(imagesDirectory, { recursive: true, force: true })
      await mkdir(imagesDirectory, { recursive: true })
      await copyFile(
         join(contentDirectory, 'photos', coverPhoto.id, coverPhoto.image),
         join(imagesDirectory, coverName)
      )

      const title = existing.title || albumRef.title
      const generatedDescription =
         albumRef.source === 'filesystem'
            ? `Photos from ${albumRef.path.join(' / ')}`
            : `Photos tagged for ${title}`
      const description =
         existing.description &&
         !existing.description.startsWith('Photos tagged for ') &&
         !existing.description.startsWith('Photos from ')
            ? existing.description
            : generatedDescription
      const date =
         existing.date ||
         newestPhotoDate(entries) ||
         new Date().toISOString().slice(0, 10)
      const tags = existing.tags ?? []
      const body = existing.body?.trim() ? `\n${existing.body.trim()}\n` : '\n'
      const frontmatter = [
         '---',
         `title: ${JSON.stringify(title)}`,
         `description: ${JSON.stringify(description)}`,
         `date: ${date}`,
         `cover: ./images/${coverName}`,
         `tags: ${JSON.stringify(tags)}`,
         ...(albumRef.parent
            ? [`parent: ${JSON.stringify(albumRef.parent)}`]
            : []),
         `path: ${JSON.stringify(albumRef.path)}`,
         `depth: ${albumRef.depth}`,
         `photoCount: ${entries.length}`,
         `source: ${albumRef.source}`,
         'featured: false',
         'generatedBy: photo-library-scanner',
         '---',
      ].join('\n')

      await writeFile(indexPath, `${frontmatter}${body}`, 'utf8')
      writtenAlbums += 1
      logProgress('Writing albums', writtenAlbums, albumPhotos.size, album)
   }
}

/** Ensure the featured collection has a minimal content entry. */
export async function ensureFeaturedMetadata(contentDirectory: string) {
   const featuredDirectory = join(contentDirectory, 'featured')
   const indexPath = join(featuredDirectory, 'index.md')
   await mkdir(featuredDirectory, { recursive: true })
   if (existsSync(indexPath)) return

   await writeFile(
      indexPath,
      '---\ntitle: "Featured"\nsubtitle: "A little bit of this, a little bit of that."\n---\n',
      'utf8'
   )
}
