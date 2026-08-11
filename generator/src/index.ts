import chokidar from 'chokidar'
import { configFromEnvironment, PhotoGenerator } from './generator.js'

const generator = new PhotoGenerator(configFromEnvironment())
let running = false
let queued = false
let timer: NodeJS.Timeout | undefined
let stopping = false

async function run() {
  if (stopping || running) {
    queued = true
    return
  }
  running = true
  queued = false
  try {
    const result = await generator.reconcile()
    console.log(JSON.stringify({ event: 'reconcile-complete', ...result }))
  } catch (error) {
    console.error('photo generator reconciliation failed:', error)
  } finally {
    running = false
    if (queued) schedule(0)
  }
}

function schedule(delay: number) {
  queued = true
  if (timer) clearTimeout(timer)
  timer = setTimeout(() => {
    timer = undefined
    void run()
  }, delay)
}

async function main() {
  const config = configFromEnvironment()
  const watcher = chokidar.watch(config.imageDirectory, {
    ignoreInitial: true,
    atomic: true,
    awaitWriteFinish: { stabilityThreshold: config.debounceMilliseconds, pollInterval: 100 },
    ignored: (path) => path.split('/').some((part) => part.startsWith('.')),
  })
  watcher.on('all', () => schedule(config.debounceMilliseconds))
  process.once('SIGINT', () => { stopping = true; void watcher.close().then(() => process.exit(0)) })
  process.once('SIGTERM', () => { stopping = true; void watcher.close().then(() => process.exit(0)) })
  await run()
}

void main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
