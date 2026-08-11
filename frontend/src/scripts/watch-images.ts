import { config } from 'dotenv'
import { spawn } from 'child_process'
import { watch, type FSWatcher } from 'chokidar'
import { existsSync } from 'fs'
import {
   lstat,
   mkdir,
   readFile,
   readdir,
   rename,
   rm,
   symlink,
   writeFile,
} from 'fs/promises'
import { dirname, extname, join, relative, sep } from 'path'
import { fileURLToPath } from 'url'
import {
   IMAGE_EXTENSIONS,
   photoSyncApplicationPathIgnored,
   photoSyncFingerprint,
} from '../lib/photoSync'

const scriptDirectory = dirname(fileURLToPath(import.meta.url))
const frontendRoot = join(scriptDirectory, '../..')
config({ path: join(frontendRoot, '.env') })

const syncDebounceMilliseconds = 2_000
const retryDelayMilliseconds = 30_000

function log(message: string) {
   console.log(`${new Date().toISOString()} ${message}`)
}

function errorDetails(error: unknown) {
   return error instanceof Error
      ? (error.stack ?? error.message)
      : String(error)
}

function run(
   command: string,
   args: string[],
   environment: NodeJS.ProcessEnv = {}
) {
   return new Promise<void>((resolve, reject) => {
      const child = spawn(command, args, {
         cwd: frontendRoot,
         env: { ...process.env, ...environment },
         stdio: 'inherit',
      })
      child.on('error', reject)
      child.on('exit', (code, signal) => {
         if (code === 0) resolve()
         else {
            reject(
               new Error(
                  `${command} ${args.join(' ')} exited with ${signal ?? code}`
               )
            )
         }
      })
   })
}

async function replaceCurrentRelease(
   outputDirectory: string,
   releaseDirectory: string
) {
   const currentPath = join(outputDirectory, 'current')
   const temporaryLink = join(outputDirectory, `.current-${process.pid}`)
   await rm(temporaryLink, { force: true })
   await symlink(
      relative(outputDirectory, releaseDirectory),
      temporaryLink,
      'dir'
   )

   if (
      existsSync(currentPath) &&
      !(await lstat(currentPath)).isSymbolicLink()
   ) {
      await rm(currentPath, { recursive: true, force: true })
   }
   await rename(temporaryLink, currentPath)
}

async function cleanOldReleases(
   outputDirectory: string,
   currentRelease: string
) {
   const releasesDirectory = join(outputDirectory, 'releases')
   const releases = await readdir(releasesDirectory, { withFileTypes: true })
   await Promise.all(
      releases
         .filter(
            (entry) => entry.isDirectory() && entry.name !== currentRelease
         )
         .map((release) =>
            rm(join(releasesDirectory, release.name), {
               recursive: true,
               force: true,
            })
         )
   )
}

async function buildStaticRelease(
   outputDirectory: string,
   fingerprint: string
) {
   // A unique path keeps the active release intact if the process previously
   // switched Nginx successfully but exited before persisting its fingerprint.
   const releaseName = `${fingerprint.slice(0, 20)}-${Date.now()}`
   const releaseDirectory = join(outputDirectory, 'releases', releaseName)
   await mkdir(dirname(releaseDirectory), { recursive: true })

   try {
      await run('pnpm', [
         'exec',
         'astro',
         'build',
         '--outDir',
         releaseDirectory,
      ])
      if (!existsSync(join(releaseDirectory, 'index.html'))) {
         throw new Error('Astro build did not produce index.html')
      }
      return { releaseDirectory, releaseName }
   } catch (error) {
      await rm(releaseDirectory, { recursive: true, force: true })
      throw error
   }
}

async function readAppliedFingerprint(stateFile: string) {
   try {
      return (await readFile(stateFile, 'utf8')).trim()
   } catch {
      return ''
   }
}

async function saveAppliedFingerprint(stateFile: string, fingerprint: string) {
   const temporaryPath = `${stateFile}.tmp`
   await writeFile(temporaryPath, `${fingerprint}\n`, 'utf8')
   await rename(temporaryPath, stateFile)
}

function pathSegments(root: string, path: string) {
   const pathFromRoot = relative(root, path)
   return pathFromRoot ? pathFromRoot.split(sep) : []
}

function importPathIgnored(
   imageDirectory: string,
   path: string,
   details?: { isDirectory(): boolean }
) {
   const segments = pathSegments(imageDirectory, path)
   if (segments.some((segment) => segment.startsWith('.'))) return true
   if (!details || details.isDirectory()) return false

   const extension = extname(path).toLowerCase()
   return !IMAGE_EXTENSIONS.has(extension) && extension !== '.json'
}

function publicationExists(
   outputDirectory: string | undefined,
   generatedContentDirectory: string | undefined
) {
   if (outputDirectory) {
      return existsSync(join(outputDirectory, 'current', 'index.html'))
   }
   if (generatedContentDirectory) {
      return (
         existsSync(join(generatedContentDirectory, 'photos')) &&
         existsSync(join(generatedContentDirectory, 'featured', 'index.md'))
      )
   }
   return true
}

function watcherReady(watcher: FSWatcher) {
   return new Promise<void>((resolve, reject) => {
      const ready = () => {
         watcher.off('error', failed)
         resolve()
      }
      const failed = (error: unknown) => {
         watcher.off('ready', ready)
         reject(error)
      }
      watcher.once('ready', ready)
      watcher.once('error', failed)
   })
}

async function main() {
   const imageDirectory = process.env.IMAGE_DIRECTORY?.trim()
   if (!imageDirectory) throw new Error('IMAGE_DIRECTORY is required')

   const outputDirectory = process.env.PHOTO_SYNC_OUTPUT_DIRECTORY?.trim()
   const generatedContentDirectory = !outputDirectory
      ? join(frontendRoot, 'src/content')
      : undefined
   const stateDirectory =
      process.env.PHOTO_SYNC_STATE_DIRECTORY?.trim() ||
      join(frontendRoot, '.photo-sync')
   const stateFile = join(stateDirectory, 'fingerprint')
   const readyFile = join(stateDirectory, 'ready')
   const errorFile = join(stateDirectory, 'error')
   const publicAPIBaseURL = process.env.PUBLIC_API_BASE_URL?.trim() || '/api'
   const storageAPIURL = process.env.PHOTO_STORAGE_API_URL?.trim() || ''
   const syncRunID = process.env.PHOTO_SYNC_RUN_ID?.trim() || 'standalone'

   await mkdir(stateDirectory, { recursive: true })
   await Promise.all([
      rm(readyFile, { force: true }),
      rm(errorFile, { force: true }),
   ])
   if (outputDirectory) await mkdir(outputDirectory, { recursive: true })

   let appliedFingerprint = await readAppliedFingerprint(stateFile)
   let stopping = false
   let syncing = false
   let syncQueued = false
   let queuedDelay: number | undefined
   let syncTimer: NodeJS.Timeout | undefined
   let storageVerified = !storageAPIURL

   const importWatcher = watch(imageDirectory, {
      ignoreInitial: true,
      atomic: true,
      awaitWriteFinish: {
         stabilityThreshold: syncDebounceMilliseconds,
         pollInterval: 100,
      },
      ignored: (path, details) =>
         importPathIgnored(imageDirectory, path, details),
   })
   const applicationWatcher = watch(frontendRoot, {
      ignoreInitial: true,
      atomic: true,
      awaitWriteFinish: {
         stabilityThreshold: syncDebounceMilliseconds,
         pollInterval: 100,
      },
      ignored: (path, details) =>
         photoSyncApplicationPathIgnored(
            frontendRoot,
            path,
            Boolean(details?.isFile())
         ),
   })
   const watchers = [importWatcher, applicationWatcher]

   const synchronize = async () => {
      const fingerprint = await photoSyncFingerprint(
         imageDirectory,
         frontendRoot,
         publicAPIBaseURL,
         storageAPIURL
      )
      const publicationRequired =
         fingerprint !== appliedFingerprint ||
         !publicationExists(outputDirectory, generatedContentDirectory)
      if (storageVerified && !publicationRequired) {
         return
      }

      const verifyingStorage = !storageVerified
      log(
         verifyingStorage
            ? 'Verifying cached originals and refreshing the photo catalog'
            : 'Photo library difference detected; starting sync'
      )
      await run(
         'pnpm',
         ['run', 'scan'],
         verifyingStorage ? { VERIFY_STORAGE: 'true' } : undefined
      )
      if (verifyingStorage) {
         storageVerified = true
         log('Garage storage verification completed')
      }

      const afterScan = await photoSyncFingerprint(
         imageDirectory,
         frontendRoot,
         publicAPIBaseURL,
         storageAPIURL
      )
      if (afterScan !== fingerprint) {
         syncQueued = true
         log('Photo library changed during sync; another sync will follow')
         return
      }

      if (!publicationRequired) return

      if (outputDirectory) {
         const release = await buildStaticRelease(outputDirectory, fingerprint)
         const afterBuild = await photoSyncFingerprint(
            imageDirectory,
            frontendRoot,
            publicAPIBaseURL,
            storageAPIURL
         )
         if (afterBuild !== fingerprint) {
            await rm(release.releaseDirectory, {
               recursive: true,
               force: true,
            })
            syncQueued = true
            log(
               'Photo library changed during the static build; another build will follow'
            )
            return
         }

         await replaceCurrentRelease(outputDirectory, release.releaseDirectory)
         await cleanOldReleases(outputDirectory, release.releaseName)
      }

      await saveAppliedFingerprint(stateFile, fingerprint)
      appliedFingerprint = fingerprint
      log('Photo library sync completed')
   }

   const armSyncTimer = () => {
      if (stopping || syncing || syncTimer || !syncQueued) return
      const delay = queuedDelay ?? syncDebounceMilliseconds
      queuedDelay = undefined
      syncTimer = setTimeout(() => {
         syncTimer = undefined
         void runScheduledSync()
      }, delay)
   }

   const scheduleSync = (delay = syncDebounceMilliseconds) => {
      syncQueued = true
      queuedDelay =
         queuedDelay === undefined ? delay : Math.min(queuedDelay, delay)
      if (syncTimer) {
         clearTimeout(syncTimer)
         syncTimer = undefined
      }
      armSyncTimer()
   }

   const runScheduledSync = async () => {
      if (stopping || syncing || !syncQueued) return
      syncing = true
      syncQueued = false
      try {
         log('Reconciling photo library')
         await synchronize()
         if (!syncQueued) {
            await rm(errorFile, { force: true })
            await writeFile(
               readyFile,
               `${syncRunID}\n${new Date().toISOString()}\n`,
               'utf8'
            )
         }
      } catch (error) {
         console.error(`${new Date().toISOString()} Photo sync failed:`, error)
         try {
            await writeFile(
               errorFile,
               `${syncRunID}\n${new Date().toISOString()} ${errorDetails(error)}\n`,
               'utf8'
            )
         } catch (stateError) {
            console.error(
               `${new Date().toISOString()} Could not record photo sync failure:`,
               stateError
            )
         }
         if (!stopping) scheduleSync(retryDelayMilliseconds)
      } finally {
         syncing = false
         armSyncTimer()
      }
   }

   for (const watcher of watchers) {
      watcher.on('all', () => scheduleSync())
      watcher.on('error', (error) => {
         console.error(
            `${new Date().toISOString()} Photo watcher failed:`,
            error
         )
         process.exitCode = 1
         process.kill(process.pid, 'SIGTERM')
      })
   }

   await Promise.all(watchers.map(watcherReady))
   log(
      `Watching ${imageDirectory} for filesystem changes${
         outputDirectory
            ? `; publishing static releases to ${outputDirectory}`
            : ''
      }`
   )
   scheduleSync()

   await new Promise<void>((resolve) => {
      const stop = () => {
         if (stopping) return
         stopping = true
         if (syncTimer) clearTimeout(syncTimer)
         void Promise.all(watchers.map((watcher) => watcher.close())).finally(
            resolve
         )
      }
      process.once('SIGINT', stop)
      process.once('SIGTERM', stop)
   })
}

main().catch((error) => {
   console.error('Photo sync could not start:', error)
   process.exitCode = 1
})
