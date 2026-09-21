import { createServer, type RequestListener } from 'node:http'
import type { AddressInfo } from 'node:net'
import { once } from 'node:events'
import { afterEach, describe, expect, it } from 'vitest'
import { BackendClient } from '../src/publishing/backend-client.js'

const servers: ReturnType<typeof createServer>[] = []

afterEach(async () => {
  await Promise.all(servers.splice(0).map(async (server) => {
    if (server.listening) {
      server.close()
      await once(server, 'close')
    }
  }))
})

async function startServer(handler: RequestListener) {
  const server = createServer(handler)
  servers.push(server)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address() as AddressInfo
  return `http://127.0.0.1:${address.port}`
}

describe('BackendClient catalog delta protocol', () => {
  it('decodes the compact revisioned catalog manifest', async () => {
    const backendURL = await startServer((request, response) => {
      if (request.url !== '/private/v1/catalog/manifest') {
        response.writeHead(404).end()
        return
      }
      response.setHeader('Content-Type', 'application/json')
      response.end(JSON.stringify({
        revision: 7,
        photos: [{
          sourcePath: 'Travel/photo.jpg',
          originalKey: 'library/Travel/photo.jpg',
          thumbnailKey: 'thumbnails/v1/photo.webp',
          fingerprint: 'fingerprint',
          thumbnailVersion: 'sharp-webp-v1',
        }],
      }))
    })

    const client = new BackendClient({ backendURL, sitePassword: 'test-password' })
    await expect(client.catalogManifest()).resolves.toEqual({
      revision: 7,
      photos: [{
        sourcePath: 'Travel/photo.jpg',
        originalKey: 'library/Travel/photo.jpg',
        thumbnailKey: 'thumbnails/v1/photo.webp',
        fingerprint: 'fingerprint',
        thumbnailVersion: 'sharp-webp-v1',
      }],
    })
  })

  it('returns the revision from a successful delta publication', async () => {
    const backendURL = await startServer((request, response) => {
      if (request.url === '/private/v1/publication-lease' && request.method === 'POST') {
        response.setHeader('Content-Type', 'application/json')
        response.writeHead(201).end(JSON.stringify({ token: 'lease', expiresAt: new Date(Date.now() + 60_000).toISOString() }))
        return
      }
      if (request.url === '/private/v1/publication-lease' && request.method === 'DELETE') {
        response.writeHead(204).end()
        return
      }
      if (request.url === '/private/v1/generations/generation/publish' && request.method === 'POST') {
        response.setHeader('Content-Type', 'application/json')
        response.end(JSON.stringify({ revision: 8 }))
        return
      }
      response.writeHead(404).end()
    })

    const client = new BackendClient({ backendURL, sitePassword: 'test-password' })
    await expect(client.withPublicationLease(() => client.publishWithSettings('generation', {
      title: 'Featured',
      subtitle: 'Latest',
      photos: [],
    }))).resolves.toEqual({ revision: 8 })
  })

  it('updates homepage featured settings through the publication lease', async () => {
    let receivedSettings: unknown
    let receivedLease = ''
    const backendURL = await startServer(async (request, response) => {
      if (request.url === '/private/v1/publication-lease' && request.method === 'POST') {
        response.setHeader('Content-Type', 'application/json')
        response.writeHead(201).end(JSON.stringify({ token: 'lease', expiresAt: new Date(Date.now() + 60_000).toISOString() }))
        return
      }
      if (request.url === '/private/v1/publication-lease' && request.method === 'DELETE') {
        response.writeHead(204).end()
        return
      }
      if (request.url === '/private/v1/site-settings' && request.method === 'PUT') {
        const leaseHeader = request.headers['x-photo-publication-lease']
        receivedLease = Array.isArray(leaseHeader) ? leaseHeader[0] ?? '' : leaseHeader ?? ''
        const body = await new Promise<string>((resolve, reject) => {
          let contents = ''
          request.setEncoding('utf8')
          request.on('data', (chunk) => { contents += chunk })
          request.on('end', () => resolve(contents))
          request.on('error', reject)
        })
        receivedSettings = JSON.parse(body)
        response.writeHead(204).end()
        return
      }
      response.writeHead(404).end()
    })

    const client = new BackendClient({ backendURL, sitePassword: 'test-password' })
    await expect(client.withPublicationLease(() => client.updateSiteSettings({
      title: 'Featured',
      subtitle: 'Latest',
      photos: ['Travel/photo.jpg'],
    }))).resolves.toBeUndefined()
    expect(receivedLease).toBe('lease')
    expect(receivedSettings).toEqual({
      title: 'Featured',
      subtitle: 'Latest',
      photos: ['Travel/photo.jpg'],
    })
  })
})
