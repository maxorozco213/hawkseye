import { createHash } from 'crypto'
import { readFile, readdir, stat } from 'fs/promises'
import { extname, join, relative, sep } from 'path'

const IMAGE_EXTENSIONS = new Set([
   '.jpg',
   '.jpeg',
   '.png',
   '.webp',
   '.avif',
   '.gif',
])

interface FingerprintEntry {
   path: string
   size: number
   modifiedAt: number
   contents?: string
}

function portablePath(root: string, path: string) {
   return relative(root, path).split(sep).join('/')
}

async function importEntries(
   root: string,
   directory = root
): Promise<FingerprintEntry[]> {
   const entries = await readdir(directory, { withFileTypes: true })
   const fingerprints: FingerprintEntry[] = []

   for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      const path = join(directory, entry.name)

      if (entry.isDirectory()) {
         fingerprints.push(...(await importEntries(root, path)))
         continue
      }
      if (!entry.isFile()) continue

      const extension = extname(entry.name).toLowerCase()
      if (!IMAGE_EXTENSIONS.has(extension) && extension !== '.json') continue

      const details = await stat(path)
      fingerprints.push({
         path: portablePath(root, path),
         size: details.size,
         modifiedAt: details.mtimeMs,
         ...(extension === '.json'
            ? {
                 contents: createHash('sha256')
                    .update(await readFile(path))
                    .digest('hex'),
              }
            : {}),
      })
   }

   return fingerprints
}

async function applicationEntries(
   root: string,
   directory: string
): Promise<Array<{ path: string; contents: string }>> {
   const entries = await readdir(directory, { withFileTypes: true })
   const fingerprints: Array<{ path: string; contents: string }> = []

   for (const entry of entries) {
      if (
         entry.name.startsWith('.') ||
         entry.name === 'content' ||
         entry.name === 'dist' ||
         entry.name === 'node_modules' ||
         entry.name === 'coverage'
      ) {
         continue
      }

      const path = join(directory, entry.name)
      if (entry.isDirectory()) {
         fingerprints.push(...(await applicationEntries(root, path)))
      } else if (entry.isFile() && !entry.name.includes('.test.')) {
         fingerprints.push({
            path: portablePath(root, path),
            contents: createHash('sha256')
               .update(await readFile(path))
               .digest('hex'),
         })
      }
   }

   return fingerprints
}

export async function photoSyncFingerprint(
   imageDirectory: string,
   frontendRoot: string,
   publicAPIBaseURL: string,
   storageAPIURL = ''
) {
   const [imports, application] = await Promise.all([
      importEntries(imageDirectory),
      applicationEntries(frontendRoot, frontendRoot),
   ])

   imports.sort((left, right) => left.path.localeCompare(right.path))
   application.sort((left, right) => left.path.localeCompare(right.path))

   return createHash('sha256')
      .update(
         JSON.stringify({
            imports,
            application,
            publicAPIBaseURL,
            storageAPIURL,
         })
      )
      .digest('hex')
}

export interface FingerprintObservation {
   applied: string
   pending: string
}

export function observeFingerprint(
   observation: FingerprintObservation,
   current: string,
   publicationExists: boolean
) {
   if (current === observation.applied && publicationExists) {
      return {
         observation: { ...observation, pending: '' },
         shouldPublish: false,
      }
   }
   if (current !== observation.pending) {
      return {
         observation: { ...observation, pending: current },
         shouldPublish: false,
      }
   }
   return { observation, shouldPublish: true }
}
