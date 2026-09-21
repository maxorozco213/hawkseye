import { createServer, type RequestListener } from 'node:http'
import type { AddressInfo } from 'node:net'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { publishFeatured } from '../src/cli/publish-featured.js'

const servers: ReturnType<typeof createServer>[] = []
const temporaryDirectories: string[] = []

afterEach(async () => {
  await Promise.all(servers.splice(0).map(async (server) => {
    if (server.listening) {
      server.close()
      await once(server, 'close')
    }
  }))
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})

async function startServer(handler: RequestListener) {
  const server = createServer(handler)
  servers.push(server)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address() as AddressInfo
  return `http://127.0.0.1:${address.port}`
}

describe('manual featured publication', () => {
  it('publishes local featured.json without scanning or replacing the catalog', async () => {
    const imageDirectory = await mkdtemp(join(tmpdir(), 'photo-featured-test-'))
    temporaryDirectories.push(imageDirectory)
    await writeFile(join(imageDirectory, 'featured.json'), JSON.stringify([
      'Travel/photo.jpg',
      'California/sunset.png',
    ]))

    const requests: string[] = []
    let updatePayload: unknown
    const backendURL = await startServer(async (request, response) => {
      requests.push(`${request.method} ${request.url}`)
      if (request.url === '/private/v1/publication-lease' && request.method === 'POST') {
        response.setHeader('Content-Type', 'application/json')
        response.writeHead(201).end(JSON.stringify({ token: 'lease', expiresAt: new Date(Date.now() + 60_000).toISOString() }))
        return
      }
      if (request.url === '/private/v1/publication-lease' && request.method === 'DELETE') {
        response.writeHead(204).end()
        return
      }
      if (request.url === '/api/v1/portfolio/home?page=1&pageSize=1' && request.method === 'GET') {
        response.setHeader('Content-Type', 'application/json')
        response.end(JSON.stringify({ settings: { title: 'Custom', subtitle: 'Keep me', photos: ['old/photo.jpg'] } }))
        return
      }
      if (request.url === '/private/v1/site-settings' && request.method === 'PUT') {
        const body = await new Promise<string>((resolve, reject) => {
          let contents = ''
          request.setEncoding('utf8')
          request.on('data', (chunk) => { contents += chunk })
          request.on('end', () => resolve(contents))
          request.on('error', reject)
        })
        updatePayload = JSON.parse(body)
        response.writeHead(204).end()
        return
      }
      response.writeHead(404).end()
    })

    await publishFeatured({
      imageDirectory,
      stateDirectory: join(imageDirectory, 'state'),
      backendURL,
      sitePassword: 'test-password',
      thumbnailVersion: 'sharp-webp-v1',
      debounceMilliseconds: 2000,
      logLevel: 'silent',
    })

    expect(updatePayload).toEqual({
      title: 'Custom',
      subtitle: 'Keep me',
      photos: ['Travel/photo.jpg', 'California/sunset.png'],
    })
    expect(requests).toEqual([
      'POST /private/v1/publication-lease',
      'GET /api/v1/portfolio/home?page=1&pageSize=1',
      'PUT /private/v1/site-settings',
      'DELETE /private/v1/publication-lease',
    ])
  })

  it('does not clear production when featured.json is missing', async () => {
    const imageDirectory = await mkdtemp(join(tmpdir(), 'photo-featured-test-'))
    temporaryDirectories.push(imageDirectory)

    const requests: string[] = []
    const backendURL = await startServer((request, response) => {
      requests.push(`${request.method} ${request.url}`)
      if (request.url === '/private/v1/publication-lease' && request.method === 'POST') {
        response.setHeader('Content-Type', 'application/json')
        response.writeHead(201).end(JSON.stringify({ token: 'lease', expiresAt: new Date(Date.now() + 60_000).toISOString() }))
        return
      }
      if (request.url === '/private/v1/publication-lease' && request.method === 'DELETE') {
        response.writeHead(204).end()
        return
      }
      if (request.url === '/api/v1/portfolio/home?page=1&pageSize=1' && request.method === 'GET') {
        response.setHeader('Content-Type', 'application/json')
        response.end(JSON.stringify({ settings: { title: 'Custom', subtitle: 'Keep me', photos: ['old/photo.jpg'] } }))
        return
      }
      if (request.url === '/private/v1/site-settings' && request.method === 'PUT') {
        response.writeHead(204).end()
        return
      }
      response.writeHead(404).end()
    })

    await expect(publishFeatured({
      imageDirectory,
      stateDirectory: join(imageDirectory, 'state'),
      backendURL,
      sitePassword: 'test-password',
      thumbnailVersion: 'sharp-webp-v1',
      debounceMilliseconds: 2000,
      logLevel: 'silent',
    })).rejects.toThrow('featured.json is invalid or unreadable')
    expect(requests).toEqual([])
  })
})
