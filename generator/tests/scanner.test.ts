import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { sourceMetadataSignature } from '../src/library/scanner.js'

const directories: string[] = []

afterEach(async () => {
  await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})

describe('source metadata signatures', () => {
  it('changes for file and sidecar metadata without opening the image', async () => {
    const root = await mkdtemp(join(tmpdir(), 'scanner-signature-test-'))
    directories.push(root)
    const sourcePath = join(root, 'photo.jpg')
    const sidecarPath = `${sourcePath}.json`
    await writeFile(sourcePath, 'image bytes')
    await writeFile(sidecarPath, JSON.stringify({ title: 'First' }))

    const original = await sourceMetadataSignature(root, sourcePath)
    expect(await sourceMetadataSignature(root, sourcePath)).toBe(original)

    await writeFile(sidecarPath, JSON.stringify({ title: 'Second' }))
    expect(await sourceMetadataSignature(root, sourcePath)).not.toBe(original)

    const changedSidecar = await sourceMetadataSignature(root, sourcePath)
    await writeFile(sourcePath, 'changed image bytes')
    expect(await sourceMetadataSignature(root, sourcePath)).not.toBe(changedSidecar)

    const changedFile = await sourceMetadataSignature(root, sourcePath)
    const future = new Date(Date.now() + 10_000)
    await utimes(sourcePath, future, future)
    expect(await sourceMetadataSignature(root, sourcePath)).not.toBe(changedFile)
  })
})
