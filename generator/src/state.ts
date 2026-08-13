import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type {
  GeneratorDirectoryState,
  GeneratorPhotoState,
  GeneratorState,
} from './types.js'

export function emptyState(): GeneratorState {
  return {
    version: 2,
    libraryFingerprint: '',
    published: false,
    photos: {},
    assets: {},
    directories: {},
    syncs: {},
    manifestReady: false,
    updatedAt: new Date(0).toISOString(),
  }
}

export async function loadState(path: string): Promise<GeneratorState> {
  if (!existsSync(path)) return emptyState()
  try {
    const value = JSON.parse(await readFile(path, 'utf8')) as Partial<GeneratorState>
    if (value.version === 2 && value.photos && value.assets && value.directories) {
      return {
        ...emptyState(),
        ...value,
        photos: value.photos,
        assets: value.assets,
        directories: value.directories,
        syncs: value.syncs ?? {},
        manifestReady: value.manifestReady ?? false,
      }
    }
    if ((value as unknown as { version?: number }).version === 1 && value.photos && value.assets) {
      return migrateLegacyState(value as unknown as LegacyGeneratorState)
    }
    return emptyState()
  } catch {
    return emptyState()
  }
}

interface LegacyGeneratorState {
  version: 1
  libraryFingerprint?: string
  generationId?: string
  generationFingerprint?: string
  published?: boolean
  photos: Record<string, GeneratorPhotoState>
  assets: Record<string, GeneratorPhotoState>
}

function migrateLegacyState(value: LegacyGeneratorState): GeneratorState {
  const state = emptyState()
  state.libraryFingerprint = value.libraryFingerprint ?? ''
  state.generationId = value.generationId
  state.generationFingerprint = value.generationFingerprint
  state.published = value.published ?? false
  state.photos = value.photos ?? {}
  state.assets = value.assets ?? {}
  for (const [sourcePath, photo] of Object.entries(state.photos)) {
    const directory = sourcePath.includes('/') ? sourcePath.slice(0, sourcePath.lastIndexOf('/')) : ''
    const existing = state.directories[directory] ?? {
      path: directory,
      signature: '',
      files: {},
      sourceFingerprint: '',
      photos: {},
      status: state.published ? 'published' : 'building',
    } satisfies GeneratorDirectoryState
    existing.photos[sourcePath] = photo as GeneratorPhotoState
    state.directories[directory] = existing
  }
  return state
}

export async function saveState(path: string, state: GeneratorState) {
  await mkdir(dirname(path), { recursive: true })
  const temporary = join(dirname(path), `.${state.version}.${process.pid}.tmp`)
  await writeFile(temporary, `${JSON.stringify({ ...state, updatedAt: new Date().toISOString() }, null, 2)}\n`, 'utf8')
  await rename(temporary, path)
}
