import { createHash } from 'crypto'
import { config } from 'dotenv'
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
import { basename, dirname, extname, join, relative, sep } from 'path'
import { fileURLToPath } from 'url'

config()

const scriptDirectory = dirname(fileURLToPath(import.meta.url))
const IMAGE_EXTENSIONS = new Set([
   '.jpg',
   '.jpeg',
   '.png',
   '.webp',
   '.avif',
   '.gif',
])
const KNOWN_PHOTO_FIELDS = new Set([
   'title',
   'alt',
   'date',
   'location',
   'type',
   'tags',
   'albums',
   'featured',
   'metadata',
])

type MetadataValue = string | string[]

interface PhotoSidecar {
   title?: string
   alt?: string
   date?: string
   location?: string
   type?: string
   tags?: string[]
   albums?: string[]
   featured?: boolean
   metadata?: Record<string, MetadataValue>
   [key: string]: unknown
}

interface GeneratedPhoto {
   id: string
   sourcePath: string
   title: string
   alt: string
   date?: string
   location?: string
   type?: string
   tags: string[]
   albums: string[]
   featured: boolean
   metadata: Record<string, MetadataValue>
   image: string
}

interface ExistingAlbum {
   title?: string
   description?: string
   date?: string
   tags?: string[]
   body?: string
}

async function scanImages(directory: string): Promise<string[]> {
   const entries = await readdir(directory, { withFileTypes: true })
   const images: string[] = []

   for (const entry of entries) {
      if (entry.name.startsWith('.')) continue

      const fullPath = join(directory, entry.name)
      if (entry.isDirectory()) {
         images.push(...(await scanImages(fullPath)))
      } else if (
         entry.isFile() &&
         IMAGE_EXTENSIONS.has(extname(entry.name).toLowerCase())
      ) {
         images.push(fullPath)
      }
   }

   return images.sort((left, right) => left.localeCompare(right))
}

async function readPhotoSidecar(imagePath: string): Promise<PhotoSidecar> {
   const extension = extname(imagePath)
   const candidates = [
      `${imagePath}.json`,
      join(dirname(imagePath), `${basename(imagePath, extension)}.json`),
   ]

   for (const candidate of candidates) {
      if (!existsSync(candidate)) continue

      try {
         return JSON.parse(await readFile(candidate, 'utf8')) as PhotoSidecar
      } catch (error) {
         throw new Error(`Invalid photo metadata ${candidate}: ${String(error)}`)
      }
   }

   return {}
}

function cleanList(values: unknown): string[] {
   if (!Array.isArray(values)) return []
   return Array.from(
      new Set(
         values
            .filter((value): value is string => typeof value === 'string')
            .map((value) => value.trim())
            .filter(Boolean)
      )
   )
}

function slugify(value: string): string {
   return (
      value
         .trim()
         .toLowerCase()
         .replace(/[^a-z0-9]+/g, '-')
         .replace(/^-+|-+$/g, '') || 'untitled'
   )
}

function titleFromName(value: string): string {
   const extension = extname(value)
   const name = extension ? value.slice(0, -extension.length) : value
   return name
      .split(/[-_]+/)
      .filter(Boolean)
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
      .join(' ')
}

function photoID(relativePath: string): string {
   const extension = extname(relativePath)
   const pathWithoutExtension = extension
      ? relativePath.slice(0, -extension.length)
      : relativePath
   const readable = slugify(pathWithoutExtension)
   const hash = createHash('sha1').update(relativePath).digest('hex').slice(0, 8)
   return `${readable}-${hash}`
}

function collectMetadata(sidecar: PhotoSidecar): Record<string, MetadataValue> {
   const metadata: Record<string, MetadataValue> = {}

   for (const [key, value] of Object.entries(sidecar.metadata ?? {})) {
      if (typeof value === 'string') metadata[key] = value
      else if (Array.isArray(value)) metadata[key] = cleanList(value)
   }

   for (const [key, value] of Object.entries(sidecar)) {
      if (KNOWN_PHOTO_FIELDS.has(key)) continue
      if (typeof value === 'string' || typeof value === 'number') {
         metadata[key] = String(value)
      } else if (Array.isArray(value)) {
         const list = cleanList(value)
         if (list.length) metadata[key] = list
      }
   }

   return metadata
}

async function buildPhoto(
   imageDirectory: string,
   sourcePath: string
): Promise<GeneratedPhoto> {
   const relativePath = relative(imageDirectory, sourcePath)
   const pathParts = relativePath.split(sep)
   const sourceGroup = pathParts[0]
   const isInTopLevelDirectory = pathParts.length > 1
   const isFeaturedDirectory =
      isInTopLevelDirectory && sourceGroup === 'featured'
   const sidecar = await readPhotoSidecar(sourcePath)
   const explicitAlbums = cleanList(sidecar.albums).map(slugify)
   const defaultAlbums =
      isInTopLevelDirectory && !isFeaturedDirectory
         ? [slugify(sourceGroup)]
         : []
   const albums = Array.from(new Set([...defaultAlbums, ...explicitAlbums]))
   const fallbackTitle = titleFromName(basename(sourcePath)) || 'Untitled photo'

   return {
      id: photoID(relativePath),
      sourcePath,
      title: sidecar.title?.trim() || fallbackTitle,
      alt: sidecar.alt?.trim() || sidecar.title?.trim() || fallbackTitle,
      date: sidecar.date?.trim() || undefined,
      location: sidecar.location?.trim() || undefined,
      type: sidecar.type?.trim() || undefined,
      tags: cleanList(sidecar.tags),
      albums,
      featured: sidecar.featured ?? isFeaturedDirectory,
      metadata: collectMetadata(sidecar),
      image: `image${extname(sourcePath).toLowerCase()}`,
   }
}

async function copyImage(sourcePath: string, destination: string) {
   await copyFile(sourcePath, destination)
}

async function writePhotos(
   contentDirectory: string,
   photos: GeneratedPhoto[]
): Promise<GeneratedPhoto[]> {
   const photosDirectory = join(contentDirectory, 'photos')
   await rm(photosDirectory, { recursive: true, force: true })
   await mkdir(photosDirectory, { recursive: true })
   const copiedPhotos: Array<{
      photo: GeneratedPhoto
      sourceSize: number
      sourceModifiedAt: number
   }> = []

   for (const photo of photos) {
      const photoDirectory = join(photosDirectory, photo.id)
      await mkdir(photoDirectory, { recursive: true })
      const destinationPath = join(photoDirectory, photo.image)
      await copyImage(photo.sourcePath, destinationPath)

      const [sourceDetails, destinationDetails] = await Promise.all([
         stat(photo.sourcePath),
         stat(destinationPath),
      ])
      if (sourceDetails.size !== destinationDetails.size) {
         console.warn(
            `Skipping photo that changed while being copied: ${photo.sourcePath}`
         )
         await rm(photoDirectory, { recursive: true, force: true })
         continue
      }

      const { sourcePath: _, id: __, ...photoData } = photo
      await writeFile(
         join(photoDirectory, 'index.json'),
         `${JSON.stringify(photoData, null, 2)}\n`,
         'utf8'
      )

      copiedPhotos.push({
         photo,
         sourceSize: sourceDetails.size,
         sourceModifiedAt: sourceDetails.mtimeMs,
      })
   }

   const stablePhotos: GeneratedPhoto[] = []
   for (const copied of copiedPhotos) {
      const sourceDetails = await stat(copied.photo.sourcePath)
      if (
         sourceDetails.size !== copied.sourceSize ||
         sourceDetails.mtimeMs !== copied.sourceModifiedAt
      ) {
         console.warn(
            `Skipping photo that changed during the scan: ${copied.photo.sourcePath}`
         )
         await rm(join(photosDirectory, copied.photo.id), {
            recursive: true,
            force: true,
         })
         continue
      }

      stablePhotos.push(copied.photo)
   }

   return stablePhotos
}

function readFrontmatterValue(frontmatter: string, key: string) {
   const match = frontmatter.match(new RegExp(`^${key}:\\s*(.+)$`, 'm'))
   return match?.[1]?.trim().replace(/^['"]|['"]$/g, '')
}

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

function newestPhotoDate(photos: GeneratedPhoto[]) {
   return photos
      .map((photo) => photo.date)
      .filter((date): date is string => Boolean(date))
      .sort()
      .at(-1)
}

async function writeAlbums(
   contentDirectory: string,
   photos: GeneratedPhoto[]
) {
   const albumsDirectory = join(contentDirectory, 'albums')
   await mkdir(albumsDirectory, { recursive: true })

   const albumPhotos = new Map<string, GeneratedPhoto[]>()
   for (const photo of photos) {
      for (const album of photo.albums) {
         const entries = albumPhotos.get(album) ?? []
         entries.push(photo)
         albumPhotos.set(album, entries)
      }
   }

   const activeAlbums = new Set(albumPhotos.keys())
   const existingDirectories = await readdir(albumsDirectory, {
      withFileTypes: true,
   })
   for (const directory of existingDirectories) {
      if (!directory.isDirectory() || activeAlbums.has(directory.name)) continue

      const albumDirectory = join(albumsDirectory, directory.name)
      const indexPath = join(albumDirectory, 'index.md')
      if (
         existsSync(indexPath) &&
         (await readFile(indexPath, 'utf8')).includes(
            'generatedBy: photo-library-scanner'
         )
      ) {
         await rm(albumDirectory, { recursive: true, force: true })
      }
   }

   for (const [album, entries] of albumPhotos) {
      const albumDirectory = join(albumsDirectory, album)
      const imagesDirectory = join(albumDirectory, 'images')
      const indexPath = join(albumDirectory, 'index.md')
      const existing = await readExistingAlbum(indexPath)
      const coverPhoto = entries[0]
      const coverName = `cover${extname(coverPhoto.sourcePath).toLowerCase()}`

      await rm(imagesDirectory, { recursive: true, force: true })
      await mkdir(imagesDirectory, { recursive: true })
      await copyImage(
         join(contentDirectory, 'photos', coverPhoto.id, coverPhoto.image),
         join(imagesDirectory, coverName)
      )

      const title = existing.title || titleFromName(album)
      const description = existing.description || `Photos tagged for ${title}`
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
         'featured: false',
         'generatedBy: photo-library-scanner',
         '---',
      ].join('\n')

      await writeFile(indexPath, `${frontmatter}${body}`, 'utf8')
   }
}

async function ensureFeaturedMetadata(contentDirectory: string) {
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

async function main() {
   const frontendRoot = join(scriptDirectory, '../..')
   config({ path: join(frontendRoot, '.env') })

   if (process.env.SKIP_SCAN === 'true' || process.env.CI === 'true') {
      console.warn('Skipping image scan (SKIP_SCAN=true or CI detected)')
      return
   }

   const imageDirectory = process.env.IMAGE_DIRECTORY?.trim()
   if (!imageDirectory) {
      console.warn(
         'IMAGE_DIRECTORY is not set. Skipping image scan. Set it in frontend/.env to enable static photos.'
      )
      return
   }
   if (!existsSync(imageDirectory)) {
      throw new Error(`Image directory does not exist: ${imageDirectory}`)
   }

   const contentDirectory = join(frontendRoot, 'src', 'content')
   const sourceImages = await scanImages(imageDirectory)
   const discoveredPhotos = await Promise.all(
      sourceImages.map((sourcePath) => buildPhoto(imageDirectory, sourcePath))
   )

   await mkdir(contentDirectory, { recursive: true })
   const photos = await writePhotos(contentDirectory, discoveredPhotos)
   await writeAlbums(contentDirectory, photos)
   await ensureFeaturedMetadata(contentDirectory)

   if (photos.length !== discoveredPhotos.length) {
      console.warn(
         `${discoveredPhotos.length - photos.length} changing photo(s) were omitted. Run the scan again after file transfers finish.`
      )
   }

   // Astro's content cache can retain entries after every matching file is
   // removed. A scan always represents the complete source of truth, so force
   // the next command to rebuild that cache from the generated files.
   await Promise.all([
      rm(join(frontendRoot, '.astro'), { recursive: true, force: true }),
      rm(join(frontendRoot, 'node_modules', '.astro'), {
         recursive: true,
         force: true,
      }),
   ])

   const albumCount = new Set(photos.flatMap((photo) => photo.albums)).size
   console.log(
      `✓ Indexed ${photos.length} photo(s), ${albumCount} album tag(s), and ${photos.filter((photo) => photo.featured).length} featured photo(s)`
   )
}

main().catch((error) => {
   console.error('Error scanning images:', error)
   process.exitCode = 1
})
