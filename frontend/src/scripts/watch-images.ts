import { config } from 'dotenv'
import { spawn } from 'child_process'
import { existsSync } from 'fs'
import {
   lstat,
   mkdir,
   readFile,
   readdir,
   rename,
   rm,
   stat,
   symlink,
   writeFile,
} from 'fs/promises'
import { dirname, join, relative } from 'path'
import { fileURLToPath } from 'url'
import {
   observeFingerprint,
   photoSyncFingerprint,
   type FingerprintObservation,
} from '../lib/photoSync'

const scriptDirectory = dirname(fileURLToPath(import.meta.url))
const frontendRoot = join(scriptDirectory, '../..')
config({ path: join(frontendRoot, '.env') })

function positiveInteger(value: string | undefined, fallback: number) {
   const parsed = Number(value ?? fallback)
   if (!Number.isSafeInteger(parsed) || parsed <= 0) {
      throw new Error(`Expected a positive integer, received ${value}`)
   }
   return parsed
}

function log(message: string) {
   console.log(`${new Date().toISOString()} ${message}`)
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
   const oldReleases = (
      await Promise.all(
         releases
            .filter(
               (entry) => entry.isDirectory() && entry.name !== currentRelease
            )
            .map(async (entry) => ({
               name: entry.name,
               modifiedAt: (await stat(join(releasesDirectory, entry.name)))
                  .mtimeMs,
            }))
      )
   ).sort((left, right) => right.modifiedAt - left.modifiedAt)

   await Promise.all(
      oldReleases.slice(2).map((release) =>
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
   const releaseName = fingerprint.slice(0, 20)
   const releaseDirectory = join(outputDirectory, 'releases', releaseName)
   await rm(releaseDirectory, { recursive: true, force: true })
   await mkdir(dirname(releaseDirectory), { recursive: true })

   await run('pnpm', ['exec', 'astro', 'build', '--outDir', releaseDirectory])
   if (!existsSync(join(releaseDirectory, 'index.html'))) {
      throw new Error('Astro build did not produce index.html')
   }
   return { releaseDirectory, releaseName }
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

async function main() {
   const imageDirectory = process.env.IMAGE_DIRECTORY?.trim()
   if (!imageDirectory) throw new Error('IMAGE_DIRECTORY is required')

   const outputDirectory = process.env.PHOTO_SYNC_OUTPUT_DIRECTORY?.trim()
   const generatedContentDirectory =
      process.env.PHOTO_SYNC_CONTENT_DIRECTORY?.trim() ||
      (!outputDirectory ? join(frontendRoot, 'src/content') : undefined)
   const stateDirectory =
      process.env.PHOTO_SYNC_STATE_DIRECTORY?.trim() ||
      join(frontendRoot, '.photo-sync')
   const stateFile = join(stateDirectory, 'fingerprint')
   const intervalSeconds = positiveInteger(
      process.env.PHOTO_SYNC_INTERVAL_SECONDS,
      10
   )
   const publicAPIBaseURL = process.env.PUBLIC_API_BASE_URL?.trim() || '/api'
   const storageAPIURL = process.env.PHOTO_STORAGE_API_URL?.trim() || ''

   await mkdir(stateDirectory, { recursive: true })
   if (outputDirectory) await mkdir(outputDirectory, { recursive: true })

   let observation: FingerprintObservation = {
      applied: await readAppliedFingerprint(stateFile),
      pending: '',
   }
   let stopping = false
   let storageVerified = !storageAPIURL
   process.once('SIGINT', () => {
      stopping = true
   })
   process.once('SIGTERM', () => {
      stopping = true
   })

   log(
      `Watching ${imageDirectory} every ${intervalSeconds}s${
         outputDirectory
            ? `; publishing static releases to ${outputDirectory}`
            : ''
      }`
   )

   while (!stopping) {
      try {
         if (!storageVerified) {
            log('Verifying cached originals and refreshing the photo catalog')
            await run('pnpm', ['run', 'scan'], { VERIFY_STORAGE: 'true' })
            storageVerified = true
            log('Garage storage verification completed')
         }

         const fingerprint = await photoSyncFingerprint(
            imageDirectory,
            frontendRoot,
            publicAPIBaseURL,
            storageAPIURL
         )
         const publicationExists = outputDirectory
            ? existsSync(join(outputDirectory, 'current', 'index.html'))
            : generatedContentDirectory
              ? existsSync(join(generatedContentDirectory, 'photos')) &&
                existsSync(
                   join(generatedContentDirectory, 'featured', 'index.md')
                )
              : true
         const decision = observeFingerprint(
            observation,
            fingerprint,
            publicationExists
         )
         observation = decision.observation

         if (decision.shouldPublish) {
            log('Stable photo library difference detected; starting sync')
            await run('pnpm', ['run', 'scan'])

            const afterScan = await photoSyncFingerprint(
               imageDirectory,
               frontendRoot,
               publicAPIBaseURL,
               storageAPIURL
            )
            if (afterScan !== fingerprint) {
               observation.pending = afterScan
               log('Photo library changed during sync; waiting for stability')
            } else {
               if (outputDirectory) {
                  const release = await buildStaticRelease(
                     outputDirectory,
                     fingerprint
                  )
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
                     observation.pending = afterBuild
                     log(
                        'Photo library changed during the static build; another build will follow'
                     )
                  } else {
                     await replaceCurrentRelease(
                        outputDirectory,
                        release.releaseDirectory
                     )
                     await cleanOldReleases(
                        outputDirectory,
                        release.releaseName
                     )
                  }
               }

               if (observation.pending === fingerprint) {
                  await saveAppliedFingerprint(stateFile, fingerprint)
                  observation = { applied: fingerprint, pending: '' }
                  log('Photo library sync completed')
               }
            }
         } else if (observation.pending === fingerprint) {
            log('Photo library difference detected; waiting for stability')
         }
      } catch (error) {
         console.error(`${new Date().toISOString()} Photo sync failed:`, error)
      }

      if (!stopping) {
         await new Promise((resolve) =>
            setTimeout(resolve, intervalSeconds * 1000)
         )
      }
   }
}

main().catch((error) => {
   console.error('Photo sync could not start:', error)
   process.exitCode = 1
})
