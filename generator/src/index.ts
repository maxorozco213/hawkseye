import chokidar from 'chokidar'
import { relative, sep } from 'node:path'
import { configFromEnvironment, PhotoGenerator } from './generator.js'
import { directoryPath } from './scanner.js'

const config = configFromEnvironment()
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
    const result = await generator.reconcile(directories)
    console.log(JSON.stringify({ event: 'reconcile-complete', ...result }))
  } catch (error) {
    console.error('photo generator reconciliation failed:', error)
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
    schedule(config.debounceMilliseconds, directory || '.')
  })
  process.once('SIGINT', () => { stopping = true; void watcher.close().then(() => process.exit(0)) })
  process.once('SIGTERM', () => { stopping = true; void watcher.close().then(() => process.exit(0)) })
  await run()
}

void main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
