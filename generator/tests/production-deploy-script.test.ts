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
    await chmod(docker, 0o700)

    const result = await execFileAsync(deployScript, ['--pull'], {
      cwd: projectDirectory,
      env: {
        ...process.env,
        PATH: `${binaryDirectory}:${process.env.PATH ?? ''}`,
        TEST_DOCKER_LOG: dockerLog,
      },
    })

    const dockerCalls = await readFile(dockerLog, 'utf8')
    expect(dockerCalls).toContain('compose -f docker-compose.prod.yml stop generator')
    expect(dockerCalls).toContain('pull backend generator frontend astro alloy')
    const commands = dockerCalls.split('\n')
    const validateAlloy = 'compose -f docker-compose.prod.yml run --rm --no-deps alloy validate /etc/alloy/config.alloy'
    const recreateAlloy = 'compose -f docker-compose.prod.yml up -d --no-build --no-deps --force-recreate alloy'
    expect(commands).toContain(validateAlloy)
    expect(commands).toContain(recreateAlloy)
    expect(commands.indexOf(validateAlloy)).toBeLessThan(commands.indexOf(recreateAlloy))
    expect(commands).toContain('compose -f docker-compose.prod.yml up -d --no-build --remove-orphans cloudflared')
    expect(dockerCalls).not.toMatch(/ up .* generator(?:\n|$)/)
    expect(result.stdout).toContain('generator is stopped and retained')
  })
})
