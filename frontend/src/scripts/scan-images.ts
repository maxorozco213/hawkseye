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
import sharp from 'sharp'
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
const IMAGE_CONTENT_TYPES: Record<string, string> = {
   '.jpg': 'image/jpeg',
   '.jpeg': 'image/jpeg',
   '.png': 'image/png',
   '.webp': 'image/webp',
   '.avif': 'image/avif',
   '.gif': 'image/gif',
}

function storageHeaders(headers: Record<string, string> = {}) {
   const password = process.env.SITE_PASSWORD
   return password
      ? { ...headers, 'X-Portfolio-Password': password }
      : headers
}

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
   directAlbums: string[]
   albumRefs: GeneratedAlbum[]
   featured: boolean
   metadata: Record<string, MetadataValue>
   image: string
   storageKey: string
   fullImage?: string
}

interface GeneratedAlbum {
   id: string
   title: string
   parent?: string
   path: string[]
   depth: number
   source: 'filesystem' | 'tag'
}

interface ExistingAlbum {
   title?: string
   description?: string
   date?: string
   tags?: string[]
   body?: string
}

interface ScanManifest {
   fingerprint: string
   photoCount: number
   albumCount: number
   fileVersions?: Record<string, string>
}

function sidecarCandidates(imagePath: string): string[] {
   const extension = extname(imagePath)
   return [
      `${imagePath}.json`,
      join(dirname(imagePath), `${basename(imagePath, extension)}.json`),
   ]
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
   for (const candidate of sidecarCandidates(imagePath)) {
      if (!existsSync(candidate)) continue

      try {
         return JSON.parse(await readFile(candidate, 'utf8')) as PhotoSidecar
      } catch (error) {
         throw new Error(`Invalid photo metadata ${candidate}: ${String(error)}`)
      }
   }

   return {}
}

async function photoLibraryFingerprint(
   imageDirectory: string,
   sourceImages: string[],
   fullImageBaseURL: string
): Promise<string> {
   const fingerprint = createHash('sha256')
   fingerprint.update(await readFile(fileURLToPath(import.meta.url)))
   fingerprint.update(fullImageBaseURL)

   for (const sourcePath of sourceImages) {
      const details = await stat(sourcePath)
      fingerprint.update(
         JSON.stringify([
            relative(imageDirectory, sourcePath),
            details.size,
            details.mtimeMs,
            details.ctimeMs,
         ])
      )

      for (const sidecarPath of sidecarCandidates(sourcePath)) {
         if (!existsSync(sidecarPath)) continue
         fingerprint.update(relative(imageDirectory, sidecarPath))
         fingerprint.update(await readFile(sidecarPath))
      }
   }

   return fingerprint.digest('hex')
}

async function readScanManifest(path: string): Promise<ScanManifest | null> {
   if (!existsSync(path)) return null

   try {
      return JSON.parse(await readFile(path, 'utf8')) as ScanManifest
   } catch {
      return null
   }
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

function storageKey(relativePath: string): string {
   return `library/${relativePath.split(sep).join('/')}`
}

function objectURL(apiBaseURL: string, key: string): string {
   const encodedKey = key.split('/').map(encodeURIComponent).join('/')
   return `${apiBaseURL.replace(/\/$/, '')}/v1/photos/${encodedKey}`
}

function albumID(pathParts: string[]): string {
   return pathParts.map(slugify).join('/')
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
   sourcePath: string,
   publicAPIBaseURL?: string
): Promise<GeneratedPhoto> {
   const relativePath = relative(imageDirectory, sourcePath)
   const pathParts = relativePath.split(sep)
   const directoryParts = pathParts.slice(0, -1)
   const isInTopLevelDirectory = directoryParts.length > 0
   const isFeaturedDirectory =
      isInTopLevelDirectory && directoryParts[0] === 'featured'
   const sidecar = await readPhotoSidecar(sourcePath)
   const filesystemAlbums = isFeaturedDirectory
      ? []
      : directoryParts.map((directory, index): GeneratedAlbum => {
           const albumPath = directoryParts.slice(0, index + 1)
           const parentPath = albumPath.slice(0, -1)
           return {
              id: albumID(albumPath),
              title: titleFromName(directory),
              parent: parentPath.length ? albumID(parentPath) : undefined,
              path: albumPath,
              depth: index,
              source: 'filesystem',
           }
        })
   const explicitAlbums = cleanList(sidecar.albums).map(
      (album): GeneratedAlbum => ({
         id: slugify(album),
         title: titleFromName(album),
         path: [album],
         depth: 0,
         source: 'tag',
      })
   )
   const albumRefs = Array.from(
      new Map(
         [...explicitAlbums, ...filesystemAlbums].map((album) => [
            album.id,
            album,
         ])
      ).values()
   )
   const albums = albumRefs.map((album) => album.id)
   const directAlbums = Array.from(
      new Set([
         ...explicitAlbums.map((album) => album.id),
         ...(filesystemAlbums.length
            ? [filesystemAlbums[filesystemAlbums.length - 1].id]
            : []),
      ])
   )
   const fallbackTitle = titleFromName(basename(sourcePath)) || 'Untitled photo'
   const objectKey = storageKey(relativePath)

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
      directAlbums,
      albumRefs,
      featured: sidecar.featured ?? isFeaturedDirectory,
      metadata: collectMetadata(sidecar),
      image: 'image.webp',
      storageKey: objectKey,
      fullImage: publicAPIBaseURL
         ? objectURL(publicAPIBaseURL, objectKey)
         : undefined,
   }
}

async function syncOriginals(
   photos: GeneratedPhoto[],
   storageAPIURL: string,
   previousVersions: Record<string, string>
): Promise<Record<string, string>> {
   const fileVersions: Record<string, string> = {}
   let uploaded = 0
   let nextIndex = 0

   const syncNext = async () => {
      while (nextIndex < photos.length) {
         const photo = photos[nextIndex++]
         const details = await stat(photo.sourcePath)
         const relativePath = photo.storageKey.slice('library/'.length)
         const version = `${details.size}:${details.mtimeMs}`
         fileVersions[relativePath] = version
         const endpoint = objectURL(storageAPIURL, photo.storageKey)

         const headResponse = await fetch(endpoint, {
            method: 'HEAD',
            headers: storageHeaders(),
         })
         const storedSize = Number(headResponse.headers.get('content-length'))
         if (
            headResponse.ok &&
            storedSize === details.size &&
            previousVersions[relativePath] === version
         ) {
            continue
         }

         const contents = await readFile(photo.sourcePath)
         const contentType = IMAGE_CONTENT_TYPES[extname(photo.sourcePath).toLowerCase()]
         const response = await fetch(endpoint, {
            method: 'PUT',
            headers: storageHeaders({ 'Content-Type': contentType }),
            body: contents,
         })
         if (!response.ok) {
            throw new Error(
               `Garage sync failed for ${relativePath}: ${response.status} ${await response.text()}`
            )
         }
         uploaded += 1
      }
   }

   await Promise.all(Array.from({ length: Math.min(2, photos.length) }, syncNext))
   console.log(
      `✓ Garage originals synchronized (${uploaded} uploaded, ${photos.length - uploaded} unchanged)`
   )
   return fileVersions
}

async function indexPhotoCatalog(
   photos: GeneratedPhoto[],
   storageAPIURL: string
) {
   const indexedPhotos = await Promise.all(
      photos.map(async (photo) => {
         const details = await stat(photo.sourcePath)
         const metadata = Object.fromEntries(
            Object.entries(photo.metadata).map(([key, value]) => [
               key,
               Array.isArray(value) ? value : [value],
            ])
         )
         return {
            key: photo.storageKey,
            title: photo.title,
            alt: photo.alt,
            capturedAt: photo.date,
            location: photo.location,
            contentType:
               IMAGE_CONTENT_TYPES[extname(photo.sourcePath).toLowerCase()],
            size: details.size,
            featured: photo.featured,
            tags: photo.tags,
            albums: photo.albums,
            metadata,
         }
      })
   )
   const albums = Array.from(
      new Map(
         photos.flatMap((photo) =>
            photo.albumRefs.map((album) => [
               album.id,
               {
                  path: album.id,
                  title: album.title,
                  parent: album.parent,
               },
            ] as const)
         )
      ).values()
   )
   const response = await fetch(
      `${storageAPIURL.replace(/\/$/, '')}/v1/photos/index`,
      {
         method: 'PUT',
         headers: storageHeaders({ 'Content-Type': 'application/json' }),
         body: JSON.stringify({ photos: indexedPhotos, albums }),
      }
   )
   if (!response.ok) {
      throw new Error(
         `Photo catalog indexing failed: ${response.status} ${await response.text()}`
      )
   }
   console.log(`✓ Indexed ${photos.length} photo(s) in Postgres`)
}

async function copyImage(sourcePath: string, destination: string) {
   await copyFile(sourcePath, destination)
}

async function writeThumbnailSource(sourcePath: string, destination: string) {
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
      const sourceDetails = await stat(photo.sourcePath)
      await writeThumbnailSource(photo.sourcePath, destinationPath)
      const sourceAfterThumbnail = await stat(photo.sourcePath)
      if (
         sourceDetails.size !== sourceAfterThumbnail.size ||
         sourceDetails.mtimeMs !== sourceAfterThumbnail.mtimeMs
      ) {
         console.warn(
            `Skipping photo that changed while creating its thumbnail: ${photo.sourcePath}`
         )
         await rm(photoDirectory, { recursive: true, force: true })
         continue
      }

      const {
         sourcePath: _,
         id: __,
         albumRefs: ___,
         ...photoData
      } = photo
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
   const albumRefs = new Map<string, GeneratedAlbum>()
   for (const photo of photos) {
      for (const album of photo.albumRefs) {
         const entries = albumPhotos.get(album.id) ?? []
         entries.push(photo)
         albumPhotos.set(album.id, entries)
         albumRefs.set(album.id, album)
      }
   }

   const activeAlbums = new Set(albumPhotos.keys())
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
      await copyImage(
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
   if (sourceImages.length === 0) {
      console.warn(
         `No photos found in ${imageDirectory}. Existing Garage catalog and Astro thumbnails were left unchanged.`
      )
      return
   }
   const publicAPIBaseURL =
      process.env.PUBLIC_API_BASE_URL?.trim() || '/api'
   const storageAPIURL = process.env.PHOTO_STORAGE_API_URL?.trim()
   const manifestPath = join(contentDirectory, '.photo-library-scan.json')
   const fingerprint = await photoLibraryFingerprint(
      imageDirectory,
      sourceImages,
      storageAPIURL ? publicAPIBaseURL : ''
   )
   const cachedScan = await readScanManifest(manifestPath)
   const generatedContentExists =
      existsSync(join(contentDirectory, 'photos')) &&
      existsSync(join(contentDirectory, 'albums')) &&
      existsSync(join(contentDirectory, 'featured', 'index.md'))
   const discoveredPhotos = await Promise.all(
      sourceImages.map((sourcePath) =>
         buildPhoto(
            imageDirectory,
            sourcePath,
            storageAPIURL ? publicAPIBaseURL : undefined
         )
      )
   )
   const fileVersions = storageAPIURL
      ? await syncOriginals(
           discoveredPhotos,
           storageAPIURL,
           cachedScan?.fileVersions ?? {}
        )
      : {}

   if (storageAPIURL) {
      await indexPhotoCatalog(discoveredPhotos, storageAPIURL)
   }

   if (!storageAPIURL) {
      console.warn(
         'PHOTO_STORAGE_API_URL is not set. Garage original synchronization is disabled.'
      )
   }

   if (
      generatedContentExists &&
      cachedScan?.fingerprint === fingerprint
   ) {
      if (storageAPIURL && !cachedScan.fileVersions) {
         await writeFile(
            manifestPath,
            `${JSON.stringify({ ...cachedScan, fileVersions }, null, 2)}\n`,
            'utf8'
         )
      }
      console.log(
         `✓ Photo library unchanged; using cached index for ${cachedScan.photoCount} photo(s) and ${cachedScan.albumCount} album(s)`
      )
      return
   }

   await rm(manifestPath, { force: true })

   await mkdir(contentDirectory, { recursive: true })
   const photos = await writePhotos(contentDirectory, discoveredPhotos)
   await writeAlbums(contentDirectory, photos)
   await ensureFeaturedMetadata(contentDirectory)

   if (photos.length !== discoveredPhotos.length) {
      console.warn(
         `${discoveredPhotos.length - photos.length} changing photo(s) were omitted. Run the scan again after file transfers finish.`
      )
   }

   // Invalidate Astro's content index without deleting its expensive optimized
   // image cache. Image hashes safely invalidate only changed source files.
   await Promise.all([
      rm(join(frontendRoot, '.astro'), { recursive: true, force: true }),
      rm(join(frontendRoot, 'node_modules', '.astro', 'data-store.json'), {
         force: true,
      }),
      rm(join(frontendRoot, 'node_modules', '.astro', 'data-store.json.lock'), {
         force: true,
      }),
   ])

   const albumCount = new Set(photos.flatMap((photo) => photo.albums)).size
   if (photos.length === discoveredPhotos.length) {
      const finalFingerprint = await photoLibraryFingerprint(
         imageDirectory,
         sourceImages,
         storageAPIURL ? publicAPIBaseURL : ''
      )
      if (finalFingerprint === fingerprint) {
         const manifest: ScanManifest = {
            fingerprint,
            photoCount: photos.length,
            albumCount,
            fileVersions,
         }
         await writeFile(
            manifestPath,
            `${JSON.stringify(manifest, null, 2)}\n`,
            'utf8'
         )
      }
   }

   console.log(
      `✓ Indexed ${photos.length} photo(s), ${albumCount} album tag(s), and ${photos.filter((photo) => photo.featured).length} featured photo(s)`
   )
}

main().catch((error) => {
   console.error('Error scanning images:', error)
   process.exitCode = 1
})
