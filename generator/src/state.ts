import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { GeneratorState } from './types.js'

export function emptyState(): GeneratorState {
  return {
    version: 1,
    libraryFingerprint: '',
    published: false,
    photos: {},
    assets: {},
    updatedAt: new Date(0).toISOString(),
  }
}

export async function loadState(path: string): Promise<GeneratorState> {
  if (!existsSync(path)) return emptyState()
  try {
    const value = JSON.parse(await readFile(path, 'utf8')) as Partial<GeneratorState>
    if (value.version !== 1 || !value.photos || !value.assets) return emptyState()
    return { ...emptyState(), ...value, photos: value.photos, assets: value.assets }
  } catch {
    return emptyState()
  }
}

export async function saveState(path: string, state: GeneratorState) {
  await mkdir(dirname(path), { recursive: true })
  const temporary = join(dirname(path), `.${state.version}.${process.pid}.tmp`)
  await writeFile(temporary, `${JSON.stringify({ ...state, updatedAt: new Date().toISOString() }, null, 2)}\n`, 'utf8')
  await rename(temporary, path)
}
