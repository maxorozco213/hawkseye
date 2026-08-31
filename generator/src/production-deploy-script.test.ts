import { execFile } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'

const execFileAsync = promisify(execFile)
const projectDirectory = fileURLToPath(new URL('../..', import.meta.url))
const deployScript = join(projectDirectory, 'scripts/prod-docker-up.sh')
const temporaryDirectories: string[] = []

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, {
    recursive: true,
    force: true,
  })))
})

describe('production deployment', () => {
  it('stops and retains the generator while starting the other services', async () => {
    const root = await mkdtemp(join(tmpdir(), 'photo-deploy-test-'))
    temporaryDirectories.push(root)
    const binaryDirectory = join(root, 'bin')
    const dockerLog = join(root, 'docker.log')
    await mkdir(binaryDirectory)
    const docker = join(binaryDirectory, 'docker')
    const tailscale = join(binaryDirectory, 'tailscale')
    await writeFile(docker, `#!/usr/bin/env bash
printf '%s\n' "$*" >> "$TEST_DOCKER_LOG"
if [[ "$1" == "inspect" ]]; then
  if [[ "\${*: -1}" == "container-generator" ]]; then
    printf 'false\n'
  else
    printf 'true\n'
  fi
elif [[ "$*" == *" ps -a -q generator" ]]; then
  printf 'container-generator\n'
elif [[ "$*" == *" ps -q "* ]]; then
  printf 'container-%s\n' "\${*: -1}"
fi
`)
    await writeFile(tailscale, `#!/usr/bin/env bash
if [[ "$*" == "ip -4" ]]; then
  printf '100.100.100.100\n'
  exit 0
fi
exit 2
`)
    await chmod(docker, 0o700)
    await chmod(tailscale, 0o700)

    const result = await execFileAsync(deployScript, ['--pull'], {
      cwd: projectDirectory,
      env: {
        ...process.env,
        PATH: `${binaryDirectory}:${process.env.PATH ?? ''}`,
        TEST_DOCKER_LOG: dockerLog,
        TAILSCALE_IPV4: '',
      },
    })

    const dockerCalls = await readFile(dockerLog, 'utf8')
    expect(dockerCalls).toContain('compose -f docker-compose.prod.yml stop generator')
    expect(dockerCalls).toContain('pull backend generator frontend astro alloy smb')
    expect(dockerCalls).toContain('up -d --no-build --wait --wait-timeout 180 db garage backend frontend smb')
    expect(dockerCalls).not.toMatch(/ up .* generator(?:\n|$)/)
    expect(result.stdout).toContain('SMB will listen only on Tailscale address 100.100.100.100:445')
    expect(result.stdout).toContain('generator is stopped and retained')
  })

  it('refuses to publish SMB on an address not assigned by Tailscale', async () => {
    const root = await mkdtemp(join(tmpdir(), 'photo-deploy-test-'))
    temporaryDirectories.push(root)
    const binaryDirectory = join(root, 'bin')
    await mkdir(binaryDirectory)
    const docker = join(binaryDirectory, 'docker')
    const tailscale = join(binaryDirectory, 'tailscale')
    await writeFile(docker, '#!/usr/bin/env bash\nexit 0\n')
    await writeFile(tailscale, `#!/usr/bin/env bash
printf '100.100.100.100\n'
`)
    await chmod(docker, 0o700)
    await chmod(tailscale, 0o700)

    await expect(execFileAsync(deployScript, ['--pull'], {
      cwd: projectDirectory,
      env: {
        ...process.env,
        PATH: `${binaryDirectory}:${process.env.PATH ?? ''}`,
        TAILSCALE_IPV4: '192.0.2.10',
      },
    })).rejects.toMatchObject({
      stderr: expect.stringContaining('TAILSCALE_IPV4 is not assigned to this host'),
    })
  })
})
