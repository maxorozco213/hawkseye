import chokidar from 'chokidar'
import { relative, sep } from 'node:path'
import { configFromEnvironment, PhotoGenerator } from '../publishing/generator.js'
import { createLogger, errorFields } from '../shared/logger.js'
import { directoryPath } from '../library/scanner.js'

const config = configFromEnvironment()
const logger = createLogger(config.logLevel)
const generator = new PhotoGenerator(config)
const stateRelativePath = relative(config.imageDirectory, config.stateDirectory).split(sep).join('/')
let running = false
let queued = false
let timer: NodeJS.Timeout | undefined
let stopping = false
const queuedDirectories = new Set<string>()

async function run() {
  if (stopping || running) {
    queued = true
    return
  }
  running = true
  queued = false
  const directories = queuedDirectories.size > 0 ? [...queuedDirectories] : undefined
  queuedDirectories.clear()
  try {
    logger.debug('reconcile-trigger', { directories: directories ?? [] })
    const result = await generator.reconcile(directories)
    logger.info('reconcile-complete', {
      changed: result.changed,
      photos: result.photos,
      generationID: result.generationID,
      uploadedOriginals: result.uploadedPhotos.length,
    })
  } catch (error) {
    logger.error('reconcile-run-failed', errorFields(error))
  } finally {
    running = false
    if (queued) schedule(0)
  }
}

function schedule(delay: number, directory?: string) {
  if (directory) queuedDirectories.add(directory)
  queued = true
  if (timer) clearTimeout(timer)
  timer = setTimeout(() => {
    timer = undefined
    void run()
  }, delay)
}

async function main() {
  logger.info('generator-start', {
    imageDirectory: config.imageDirectory,
    stateDirectory: config.stateDirectory,
    thumbnailVersion: config.thumbnailVersion,
    debounceMilliseconds: config.debounceMilliseconds,
    logLevel: config.logLevel,
  })
  const watcher = chokidar.watch(config.imageDirectory, {
    ignoreInitial: true,
    atomic: true,
    awaitWriteFinish: { stabilityThreshold: config.debounceMilliseconds, pollInterval: 100 },
    ignored: (path) => {
      const changedRelativePath = relative(config.imageDirectory, path).split(sep).join('/')
      return path.split('/').some((part) => part.startsWith('.')) || (
        Boolean(stateRelativePath) && (changedRelativePath === stateRelativePath || changedRelativePath.startsWith(`${stateRelativePath}/`))
      )
    },
  })
  watcher.on('all', (event, changedPath) => {
    const changedRelativePath = relative(config.imageDirectory, changedPath).split(sep).join('/')
    const directory = event.endsWith('Dir')
      ? changedRelativePath
      : directoryPath(changedRelativePath)
    logger.debug('source-change', { event, path: changedRelativePath, directory: directory || '.' })
    schedule(config.debounceMilliseconds, directory || '.')
  })
  logger.info('watcher-ready', { imageDirectory: config.imageDirectory })
  process.once('SIGINT', () => { stopping = true; void watcher.close().then(() => process.exit(0)) })
  process.once('SIGTERM', () => { stopping = true; void watcher.close().then(() => process.exit(0)) })
  await run()
}

void main().catch((error) => {
  logger.error('generator-fatal', errorFields(error))
  process.exitCode = 1
})
