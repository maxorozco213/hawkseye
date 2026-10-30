import { execFile } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'

const execFileAsync = promisify(execFile)
const projectDirectory = fileURLToPath(new URL('../..', import.meta.url))
const publishScript = join(projectDirectory, 'scripts/publish-local-photos.sh')
const temporaryDirectories: string[] = []

async function writeExecutable(path: string, contents: string) {
  await writeFile(path, contents)
  await chmod(path, 0o700)
}

async function publisherFixture() {
  const root = await mkdtemp(join(tmpdir(), 'photo-publisher-test-'))
  temporaryDirectories.push(root)
  const photoRoot = join(root, 'photos')
  const binaryDirectory = join(root, 'bin')
  const stateDirectory = join(root, 'state')
  const directoryConfigFile = join(root, 'directories')
  const excludeConfigFile = join(root, 'exclusions')
  await Promise.all([
    ...['California', 'Family', 'Other', 'Travel', 'Washington']
      .map((directory) => mkdir(join(photoRoot, directory), { recursive: true })),
    mkdir(binaryDirectory, { recursive: true }),
  ])

  const sshLog = join(root, 'ssh.log')
  const nodeStdout = join(root, 'node.stdout')
  const nodeStderr = join(root, 'node.stderr')
  const backendURLLog = join(root, 'backend-url.log')
  const pnpmLog = join(root, 'pnpm.log')
  const modeLog = join(root, 'mode.log')
  await writeExecutable(
    join(binaryDirectory, 'ssh'),
    '#!/usr/bin/env bash\nprintf \'%s\\n\' "$*" >> "$TEST_SSH_LOG"\n',
  )
  await writeExecutable(
    join(binaryDirectory, 'pnpm'),
    '#!/usr/bin/env bash\nprintf \'%s\\n\' "$GENERATOR_BACKEND_URL" > "$TEST_BACKEND_URL_LOG"\nprintf \'%s\\n\' "$*" >> "$TEST_PNPM_LOG"\nprintf \'%s\\n\' "${GENERATOR_PUBLISH_MODE:-}" >> "$TEST_MODE_LOG"\nif [[ "$*" == *"run publish"* ]]; then exit "${TEST_PUBLISH_EXIT:-${TEST_PNPM_EXIT:-0}}"; fi\nif [[ "$*" == *"run sync-manifest"* ]]; then\n  if [[ -n ${TEST_SYNC_SIGNAL:-} ]]; then kill -s "$TEST_SYNC_SIGNAL" "$PPID"; exit 143; fi\n  exit "${TEST_SYNC_MANIFEST_EXIT:-${TEST_PNPM_EXIT:-0}}"\nfi\nexit "${TEST_PNPM_EXIT:-0}"\n',
  )
  // Vitest does not forward stdout from a Node grandchild through the tested
  // Bash script. Replay it through Bash so execFile observes production output.
  await writeExecutable(
    join(binaryDirectory, 'node'),
    '#!/usr/bin/env bash\n"$TEST_REAL_NODE" "$@" > "$TEST_NODE_STDOUT" 2> "$TEST_NODE_STDERR"\nstatus=$?\ncat "$TEST_NODE_STDOUT"\ncat "$TEST_NODE_STDERR" >&2\nexit "$status"\n',
  )
  const environment: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: `${binaryDirectory}:${process.env.PATH ?? ''}`,
    LOCAL_PHOTO_ROOT: photoRoot,
    LOCAL_GENERATOR_STATE_DIRECTORY: stateDirectory,
    LOCAL_PHOTO_DIRECTORY_FILE: directoryConfigFile,
    LOCAL_PHOTO_EXCLUDE_FILE: excludeConfigFile,
    SITE_PASSWORD: 'test-password',
    TEST_BACKEND_URL_LOG: backendURLLog,
    TEST_NODE_STDERR: nodeStderr,
    TEST_NODE_STDOUT: nodeStdout,
    TEST_PNPM_LOG: pnpmLog,
    TEST_MODE_LOG: modeLog,
    TEST_REAL_NODE: process.execPath,
    TEST_SSH_LOG: sshLog,
  }
  delete environment.GENERATOR_BACKEND_URL

  return {
    backendURLLog,
    directoryConfigFile,
    environment,
    excludeConfigFile,
    photoRoot,
    pnpmLog,
    modeLog,
    sshLog,
    stateDirectory,
  }
}

async function writeV2Manifest(
  fixture: Awaited<ReturnType<typeof publisherFixture>>,
  sourcePaths: string[] = [],
) {
  await mkdir(fixture.stateDirectory, { recursive: true })
  await writeFile(join(fixture.stateDirectory, 'production-manifest.json'), JSON.stringify({
    version: 2,
    source: 'production-catalog',
    syncedAt: '2026-08-30T15:00:00.000Z',
    revision: 1,
    entries: sourcePaths.map((sourcePath) => ({
      sourcePath,
      originalKey: `library/${sourcePath}`,
      thumbnailKey: `thumbnails/sharp-webp-v1/${sourcePath}.webp`,
      fingerprint: 'known',
      thumbnailVersion: 'sharp-webp-v1',
    })),
  }))
}

async function prepareAppendPublish(fixture: Awaited<ReturnType<typeof publisherFixture>>) {
  await writeFile(join(fixture.photoRoot, 'California', 'new.jpg'), 'photo')
  await writeV2Manifest(fixture)
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, {
    recursive: true,
    force: true,
  })))
})

describe('local publisher SSH tunnel', () => {
  it('launches the local publisher UI without opening a production tunnel', async () => {
    const fixture = await publisherFixture()

    const result = await execFileAsync(publishScript, ['--ui'], {
      cwd: projectDirectory,
      env: fixture.environment,
    })

    expect(result.stdout).toContain('Starting local publisher UI')
    expect(await readFile(fixture.pnpmLog, 'utf8')).toContain('start')
    await expect(readFile(fixture.sshLog, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('does not connect when append publish has no new paths', async () => {
    const fixture = await publisherFixture()
    await writeV2Manifest(fixture)

    const result = await execFileAsync(publishScript, ['--publish'], {
      cwd: projectDirectory,
      env: fixture.environment,
    })

    expect(result.stdout).toContain('No new photos to publish')
    await expect(readFile(fixture.sshLog, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(readFile(fixture.pnpmLog, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('routes full sync to the generator full mode', async () => {
    const fixture = await publisherFixture()
    await writeV2Manifest(fixture)

    const result = await execFileAsync(publishScript, ['--full-sync'], {
      cwd: projectDirectory,
      env: fixture.environment,
    })

    expect(result.stdout).toContain('Starting full authoritative synchronization')
    expect(await readFile(fixture.pnpmLog, 'utf8')).toContain('run publish')
    expect(await readFile(fixture.modeLog, 'utf8')).toContain('full')
  })

  it('routes exact photo paths without requiring other configured folders', async () => {
    const fixture = await publisherFixture()
    await writeV2Manifest(fixture, ['Travel/edit one.jpg', 'Travel/edit two.jpg'])
    await writeFile(join(fixture.photoRoot, 'Travel', 'edit one.jpg'), 'photo')
    await writeFile(join(fixture.photoRoot, 'Travel', 'edit two.jpg'), 'photo')
    await rm(join(fixture.photoRoot, 'California'), { recursive: true })

    await execFileAsync(publishScript, ['--sync-photos', 'Travel/edit one.jpg', 'Travel/edit two.jpg'], {
      cwd: projectDirectory, env: fixture.environment,
    })

    expect(await readFile(fixture.modeLog, 'utf8')).toContain('photos')
    expect(await readFile(fixture.pnpmLog, 'utf8')).toContain('run publish Travel/edit one.jpg Travel/edit two.jpg')
  })

  it('accepts a directory and a specific file in one targeted sync', async () => {
    const fixture = await publisherFixture()
    await writeV2Manifest(fixture)
    await writeFile(join(fixture.photoRoot, 'Family', 'one.jpg'), 'photo')
    await rm(join(fixture.photoRoot, 'California'), { recursive: true })

    await execFileAsync(publishScript, ['--sync-photos', 'Travel/', 'Family/one.jpg'], {
      cwd: projectDirectory, env: fixture.environment,
    })

    expect(await readFile(fixture.pnpmLog, 'utf8')).toContain('run publish Travel/ Family/one.jpg')
    expect(await readFile(fixture.modeLog, 'utf8')).toContain('photos')
  })

  it.each(['../escape.jpg', '/absolute.jpg', 'Travel/missing.jpg', 'Other/unconfigured.jpg'])(
    'rejects invalid exact photo selections before connecting: %s', async (target) => {
      const fixture = await publisherFixture()
      await expect(execFileAsync(publishScript, ['--sync-photos', target], {
        cwd: projectDirectory, env: fixture.environment,
      })).rejects.toThrow()
      await expect(readFile(fixture.sshLog, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
    },
  )

  it('routes a manual featured.json update without entering photo publish mode', async () => {
    const fixture = await publisherFixture()
    await writeFile(join(fixture.photoRoot, 'featured.json'), '["Travel/photo.jpg"]')

    const result = await execFileAsync(publishScript, ['--publish-featured'], {
      cwd: projectDirectory,
      env: fixture.environment,
    })

    expect(result.stdout).toContain('Starting forced homepage featured publication')
    expect(await readFile(fixture.pnpmLog, 'utf8')).toContain('run publish-featured')
    expect((await readFile(fixture.modeLog, 'utf8')).trim()).toBe('')
  })

  it('imports the current production featured selection into the local photo root', async () => {
    const fixture = await publisherFixture()

    const result = await execFileAsync(publishScript, ['--sync-featured'], {
      cwd: projectDirectory,
      env: fixture.environment,
    })

    expect(result.stdout).toContain('Importing the current production featured selection')
    expect(await readFile(fixture.pnpmLog, 'utf8')).toContain('run sync-featured')
  })

  it('persists a root-relative subfolder exclusion without connecting', async () => {
    const fixture = await publisherFixture()
    await mkdir(join(fixture.photoRoot, 'Travel', 'Private'), { recursive: true })

    const result = await execFileAsync(publishScript, ['--exclude', 'Travel/Private'], {
      cwd: projectDirectory,
      env: fixture.environment,
    })

    expect(result.stdout).toContain('Excluded photo subfolder: Travel/Private')
    expect(await readFile(fixture.excludeConfigFile, 'utf8')).toBe('Travel/Private\n')
    await expect(readFile(fixture.sshLog, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('keeps the default inventory check offline', async () => {
    const fixture = await publisherFixture()

    const result = await execFileAsync(publishScript, ['--check'], {
      cwd: projectDirectory,
      env: fixture.environment,
    })

    expect(result.stdout).toContain('Read-only check complete. No backend connection was made')
    await expect(readFile(fixture.sshLog, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(readFile(fixture.backendURLLog, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('reports local counts as unknown when no production manifest exists', async () => {
    const fixture = await publisherFixture()
    await mkdir(join(fixture.photoRoot, 'California', 'Trips'), { recursive: true })
    await writeFile(join(fixture.photoRoot, 'California', 'Trips', 'new.jpg'), '')

    const result = await execFileAsync(publishScript, ['--check'], {
      cwd: projectDirectory,
      env: fixture.environment,
    })

    expect(result.stdout).toContain('Production manifest unavailable:')
    expect(result.stdout).toContain('California: 1 local, new unknown')
    expect(result.stdout).toContain('Total: 1 local, new unknown')
  })

  it('rejects a missing configured folder during an offline check', async () => {
    const fixture = await publisherFixture()
    await rm(join(fixture.photoRoot, 'Family'), { recursive: true })

    await expect(execFileAsync(publishScript, ['--check'], {
      cwd: projectDirectory,
      env: fixture.environment,
    })).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringContaining('Required photo folder is missing:'),
    })
  })

  it('reports nested new photos from the cached production manifest', async () => {
    const fixture = await publisherFixture()
    await Promise.all([
      mkdir(join(fixture.photoRoot, 'California', 'Trips'), { recursive: true }),
      mkdir(fixture.stateDirectory, { recursive: true }),
    ])
    await Promise.all([
      writeFile(join(fixture.photoRoot, 'California', 'existing.jpg'), ''),
      writeFile(join(fixture.photoRoot, 'California', 'Trips', 'new.jpg'), ''),
      writeFile(join(fixture.stateDirectory, 'production-manifest.json'), JSON.stringify({
        version: 1,
        source: 'production-catalog',
        syncedAt: '2026-08-30T15:00:00.000Z',
        sourcePaths: ['California/existing.jpg'],
      })),
    ])

    const result = await execFileAsync(publishScript, ['--check'], {
      cwd: projectDirectory,
      env: fixture.environment,
    })

    expect(result.stdout).toContain('Production manifest synced: 2026-08-30T15:00:00.000Z')
    expect(result.stdout).toContain('California: 2 local, 1 new')
    expect(result.stdout).toContain('Total: 2 local, 1 new')
    await expect(readFile(fixture.sshLog, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('excludes a subtree and reports the production photos it will remove', async () => {
    const fixture = await publisherFixture()
    await Promise.all([
      mkdir(join(fixture.photoRoot, 'California', 'Private'), { recursive: true }),
      mkdir(fixture.stateDirectory, { recursive: true }),
    ])
    await Promise.all([
      writeFile(join(fixture.photoRoot, 'California', 'public.jpg'), ''),
      writeFile(join(fixture.photoRoot, 'California', 'Private', 'hidden.jpg'), ''),
      writeFile(fixture.excludeConfigFile, 'California/Private\n'),
      writeFile(join(fixture.stateDirectory, 'production-manifest.json'), JSON.stringify({
        version: 1,
        source: 'production-catalog',
        syncedAt: '2026-08-30T15:00:00.000Z',
        sourcePaths: [
          'California/public.jpg',
          'California/Private/hidden.jpg',
        ],
      })),
    ])

    const result = await execFileAsync(publishScript, ['--check'], {
      cwd: projectDirectory,
      env: fixture.environment,
    })

    expect(result.stdout).toContain('California: 1 local, 0 new, 1 production removal')
    expect(result.stdout).toContain('Total: 1 local, 0 new, 1 production removal')
    await expect(readFile(fixture.sshLog, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('opens and closes the production tunnel around publication', async () => {
    const fixture = await publisherFixture()
    await prepareAppendPublish(fixture)

    const result = await execFileAsync(publishScript, ['--publish'], {
      cwd: projectDirectory,
      env: fixture.environment,
    })

    expect(result.stdout).toContain('Opening production SSH tunnel through deploy@portfolio-host')
    expect(await readFile(fixture.backendURLLog, 'utf8')).toBe('http://127.0.0.1:44000\n')
    const sshCalls = (await readFile(fixture.sshLog, 'utf8')).trim().split('\n')
    expect(sshCalls).toHaveLength(2)
    expect(sshCalls[0]).toContain('-L 127.0.0.1:44000:127.0.0.1:44000')
    expect(sshCalls[0]).not.toContain('ProxyCommand=')
    expect(sshCalls[0]).toMatch(/deploy@portfolio-host$/)
    expect(sshCalls[1]).toContain('-O exit deploy@portfolio-host')
  })

  it('publishes without an extra authority confirmation', async () => {
    const fixture = await publisherFixture()
    await prepareAppendPublish(fixture)

    const result = await execFileAsync(publishScript, ['--publish'], {
      cwd: projectDirectory,
      env: fixture.environment,
    })
    expect(result.stdout).toContain('Starting append publication for new photos only')
    expect(result.stderr).not.toContain('local production manifest refresh failed')
  })

  it('refreshes the production manifest after a successful publication', async () => {
    const fixture = await publisherFixture()
    await prepareAppendPublish(fixture)

    const result = await execFileAsync(publishScript, ['--publish'], {
      cwd: projectDirectory,
      env: fixture.environment,
    })

    expect(result.stdout).toContain('Local production manifest updated from the delta response')
    const pnpmCalls = (await readFile(fixture.pnpmLog, 'utf8')).trim().split('\n')
    expect(pnpmCalls).toHaveLength(1)
    expect(pnpmCalls[0]).toContain('run publish')
  })

  it('does not run a second manifest refresh after delta publication', async () => {
    const fixture = await publisherFixture()
    await prepareAppendPublish(fixture)
    fixture.environment.TEST_SYNC_MANIFEST_EXIT = '9'

    await expect(execFileAsync(publishScript, ['--publish'], {
      cwd: projectDirectory,
      env: fixture.environment,
    })).resolves.toBeDefined()
    const pnpmCalls = (await readFile(fixture.pnpmLog, 'utf8')).trim().split('\n')
    expect(pnpmCalls).toHaveLength(1)
    expect(pnpmCalls[0]).toContain('run publish')
  })

  it('uses the explicit private backend for append publication', async () => {
    const fixture = await publisherFixture()
    await prepareAppendPublish(fixture)
    fixture.environment.GENERATOR_BACKEND_URL = 'http://private-backend:4000'

    await expect(execFileAsync(publishScript, ['--publish'], {
      cwd: projectDirectory,
      env: fixture.environment,
    })).resolves.toBeDefined()
    await expect(readFile(fixture.sshLog, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('manually refreshes the manifest without publishing or requiring the photo root', async () => {
    const fixture = await publisherFixture()
    fixture.environment.LOCAL_PHOTO_ROOT = join(fixture.photoRoot, 'missing')

    const result = await execFileAsync(publishScript, ['--sync-manifest'], {
      cwd: projectDirectory,
      env: fixture.environment,
    })

    expect(result.stdout).toContain('Refreshing the local production manifest')
    expect(result.stdout).toContain('Local production manifest refreshed')
    expect(result.stdout).toContain('Local comparison skipped because the photo root is unavailable')
    const pnpmCalls = (await readFile(fixture.pnpmLog, 'utf8')).trim().split('\n')
    expect(pnpmCalls).toHaveLength(1)
    expect(pnpmCalls[0]).toContain('run sync-manifest')
    expect(pnpmCalls[0]).not.toContain('run publish')
    const sshCalls = (await readFile(fixture.sshLog, 'utf8')).trim().split('\n')
    expect(sshCalls).toHaveLength(2)
  })

  it('prints an exclusion-aware local comparison after a manual manifest refresh', async () => {
    const fixture = await publisherFixture()
    await Promise.all([
      mkdir(join(fixture.photoRoot, 'Other', 'Private'), { recursive: true }),
      mkdir(fixture.stateDirectory, { recursive: true }),
    ])
    await Promise.all([
      writeFile(join(fixture.photoRoot, 'Other', 'public.jpg'), ''),
      writeFile(join(fixture.photoRoot, 'Other', 'Private', 'hidden.jpg'), ''),
      writeFile(fixture.excludeConfigFile, 'Other/Private\n'),
      writeFile(join(fixture.stateDirectory, 'production-manifest.json'), JSON.stringify({
        version: 1,
        source: 'production-catalog',
        syncedAt: '2026-09-01T18:00:00.000Z',
        sourcePaths: [],
      })),
    ])

    const result = await execFileAsync(publishScript, ['--sync-manifest'], {
      cwd: projectDirectory,
      env: fixture.environment,
    })

    expect(result.stdout).toContain('Local comparison against the refreshed production manifest')
    expect(result.stdout).toContain('Other: 1 local, 1 new, 0 production removals')
    expect(result.stdout).toContain('Total: 1 local, 1 new, 0 production removals')
  })

  it('manually refreshes the manifest without loading local scope configuration', async () => {
    const fixture = await publisherFixture()
    await writeFile(fixture.directoryConfigFile, '../invalid-local-scope\n')

    await expect(execFileAsync(publishScript, ['--sync-manifest'], {
      cwd: projectDirectory,
      env: fixture.environment,
    })).resolves.toMatchObject({
      stdout: expect.stringContaining('Local production manifest refreshed'),
    })
  })

  it('supports a different target and ports', async () => {
    const fixture = await publisherFixture()
    await prepareAppendPublish(fixture)
    fixture.environment.LOCAL_PUBLISH_SSH_TARGET = 'publisher@photos'
    fixture.environment.LOCAL_PUBLISH_LOCAL_PORT = '45123'
    fixture.environment.LOCAL_PUBLISH_REMOTE_PORT = '45124'

    await execFileAsync(publishScript, ['--publish'], {
      cwd: projectDirectory,
      env: fixture.environment,
    })

    expect(await readFile(fixture.backendURLLog, 'utf8')).toBe('http://127.0.0.1:45123\n')
    const sshCalls = (await readFile(fixture.sshLog, 'utf8')).trim().split('\n')
    expect(sshCalls[0]).toContain('-L 127.0.0.1:45123:127.0.0.1:45124')
    expect(sshCalls[0]).toMatch(/publisher@photos$/)
    expect(sshCalls[1]).toContain('-O exit publisher@photos')
  })

  it('uses an explicit private backend without opening SSH', async () => {
    const fixture = await publisherFixture()
    await prepareAppendPublish(fixture)
    fixture.environment.GENERATOR_BACKEND_URL = 'http://private-backend:4000'

    await execFileAsync(publishScript, ['--publish'], {
      cwd: projectDirectory,
      env: fixture.environment,
    })

    expect(await readFile(fixture.backendURLLog, 'utf8')).toBe('http://private-backend:4000\n')
    await expect(readFile(fixture.sshLog, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('closes the tunnel when publication fails', async () => {
    const fixture = await publisherFixture()
    await prepareAppendPublish(fixture)
    fixture.environment.TEST_PNPM_EXIT = '7'

    await expect(execFileAsync(publishScript, ['--publish'], {
      cwd: projectDirectory,
      env: fixture.environment,
    })).rejects.toMatchObject({ code: 7 })

    const sshCalls = (await readFile(fixture.sshLog, 'utf8')).trim().split('\n')
    expect(sshCalls).toHaveLength(2)
    expect(sshCalls[1]).toContain('-O exit deploy@portfolio-host')
  })
})
