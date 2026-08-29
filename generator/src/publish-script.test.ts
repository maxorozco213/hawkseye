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
  await Promise.all([
    ...['California', 'Family', 'Other', 'Travel', 'Washington']
      .map((directory) => mkdir(join(photoRoot, directory), { recursive: true })),
    mkdir(binaryDirectory, { recursive: true }),
  ])

  const sshLog = join(root, 'ssh.log')
  const backendURLLog = join(root, 'backend-url.log')
  await writeExecutable(
    join(binaryDirectory, 'ssh'),
    '#!/usr/bin/env bash\nprintf \'%s\\n\' "$*" >> "$TEST_SSH_LOG"\n',
  )
  await writeExecutable(
    join(binaryDirectory, 'pnpm'),
    '#!/usr/bin/env bash\nprintf \'%s\\n\' "$GENERATOR_BACKEND_URL" > "$TEST_BACKEND_URL_LOG"\nexit "${TEST_PNPM_EXIT:-0}"\n',
  )
  await writeExecutable(join(binaryDirectory, 'tailscale'), '#!/usr/bin/env bash\nexit 0\n')

  const environment: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: `${binaryDirectory}:${process.env.PATH ?? ''}`,
    LOCAL_PHOTO_ROOT: photoRoot,
    LOCAL_GENERATOR_STATE_DIRECTORY: join(root, 'state'),
    LOCAL_PHOTO_DIRECTORY_FILE: join(root, 'directories'),
    LOCAL_PUBLISH_AUTHORITY_CONFIRMED: '1',
    SITE_PASSWORD: 'test-password',
    TEST_BACKEND_URL_LOG: backendURLLog,
    TEST_SSH_LOG: sshLog,
  }
  delete environment.GENERATOR_BACKEND_URL

  return { backendURLLog, environment, sshLog }
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, {
    recursive: true,
    force: true,
  })))
})

describe('local publisher SSH tunnel', () => {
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

  it('opens and closes the production tunnel around publication', async () => {
    const fixture = await publisherFixture()

    const result = await execFileAsync(publishScript, ['--publish'], {
      cwd: projectDirectory,
      env: fixture.environment,
    })

    expect(result.stdout).toContain('Opening production SSH tunnel through deploy@portfolio-host')
    expect(await readFile(fixture.backendURLLog, 'utf8')).toBe('http://127.0.0.1:44000\n')
    const sshCalls = (await readFile(fixture.sshLog, 'utf8')).trim().split('\n')
    expect(sshCalls).toHaveLength(2)
    expect(sshCalls[0]).toContain('-L 127.0.0.1:44000:127.0.0.1:44000')
    expect(sshCalls[0]).toContain('ProxyCommand=tailscale nc %h %p')
    expect(sshCalls[0]).toMatch(/deploy@portfolio-host$/)
    expect(sshCalls[1]).toContain('-O exit deploy@portfolio-host')
  })

  it('supports a different target and ports', async () => {
    const fixture = await publisherFixture()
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
