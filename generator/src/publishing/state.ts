import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type {
  GeneratorDirectoryState,
  GeneratorPhotoState,
  GeneratorState,
} from '../shared/types.js'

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
        photos: cleanPhotoStates(value.photos),
        assets: cleanPhotoStates(value.assets),
        directories: cleanDirectoryStates(value.directories),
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
  state.photos = cleanPhotoStates(value.photos ?? {})
  state.assets = cleanPhotoStates(value.assets ?? {})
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

function cleanPhotoState(photo: GeneratorPhotoState): GeneratorPhotoState {
  const { featured: _featured, ...clean } = photo as GeneratorPhotoState & { featured?: unknown }
  return clean
}

function cleanPhotoStates(photos: Record<string, GeneratorPhotoState>): Record<string, GeneratorPhotoState> {
  return Object.fromEntries(Object.entries(photos).map(([path, photo]) => [path, cleanPhotoState(photo)]))
}

function cleanDirectoryStates(
  directories: Record<string, GeneratorDirectoryState>,
): Record<string, GeneratorDirectoryState> {
  return Object.fromEntries(Object.entries(directories).map(([path, directory]) => [path, {
    ...directory,
    photos: cleanPhotoStates(directory.photos),
  }]))
}

export async function saveState(path: string, state: GeneratorState) {
  await mkdir(dirname(path), { recursive: true })
  const temporary = join(dirname(path), `.${state.version}.${process.pid}.tmp`)
  await writeFile(temporary, `${JSON.stringify({ ...state, updatedAt: new Date().toISOString() }, null, 2)}\n`, 'utf8')
  await rename(temporary, path)
}
