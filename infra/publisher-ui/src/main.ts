import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { loadConfig } from './config.js'
import { buildPhotoIndex } from './photo-index.js'
import { ThumbnailCache } from './thumbnails.js'
import { OperationRunner } from './operations.js'
import { createPublisherServer } from './server.js'

async function main() {
  const config = loadConfig()
  const index = await buildPhotoIndex(config)
  const operations = new OperationRunner(config.publisherScript, process.env)
  const { server } = createPublisherServer({ config, index, thumbnails: new ThumbnailCache(config.cacheDirectory), operations })
  server.listen(config.port, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('publisher UI did not bind a TCP port')
  const url = `http://127.0.0.1:${address.port}`
  console.log(`PUBLISHER_UI_URL=${url}`)
  if (process.env.PUBLISHER_UI_OPEN_BROWSER !== 'false') {
    const wsl = Boolean(process.env.WSL_DISTRO_NAME || process.env.WSL_INTEROP)
    const child = wsl
      ? spawn('cmd.exe', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' })
      : spawn('xdg-open', [url], { detached: true, stdio: 'ignore' })
    child.on('error', () => console.log(`Open this URL in a browser: ${url}`))
    child.unref()
  }
  const stop = async () => { operations.interrupt(); server.close(); await once(server, 'close').catch(() => undefined) }
  process.once('SIGINT', () => void stop().then(() => process.exit(130)))
  process.once('SIGTERM', () => void stop().then(() => process.exit(143)))
}

void main().catch((error) => { console.error(error instanceof Error ? error.stack : String(error)); process.exitCode = 1 })
