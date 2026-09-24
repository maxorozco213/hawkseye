import { mkdir, open, readFile, rename } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { PhotoIndex } from './types.js'

export interface FeaturedSelection {
  paths: string[]
  invalid: Array<{ value: unknown; reason: string }>
  missing: boolean
}

export async function readFeatured(index: PhotoIndex): Promise<FeaturedSelection> {
  const path = join(index.root, 'featured.json')
  let parsed: unknown
  try {
    parsed = JSON.parse(await readFile(path, 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { paths: [], invalid: [], missing: true }
    return { paths: [], invalid: [{ value: null, reason: 'featured.json is unreadable or malformed' }], missing: false }
  }
  if (!Array.isArray(parsed)) return { paths: [], invalid: [{ value: parsed, reason: 'selection must be an array' }], missing: false }
  const paths: string[] = []
  const invalid: FeaturedSelection['invalid'] = []
  const seen = new Set<string>()
  for (const value of parsed) {
    if (typeof value !== 'string') invalid.push({ value, reason: 'entry is not a string' })
    else if (seen.has(value)) invalid.push({ value, reason: 'duplicate entry' })
    else if (!index.byPath.has(value)) invalid.push({ value, reason: 'photo is missing, excluded, or outside configured folders' })
    else { seen.add(value); paths.push(value) }
  }
  return { paths, invalid, missing: false }
}

export async function saveFeatured(index: PhotoIndex, paths: unknown): Promise<string[]> {
  if (!Array.isArray(paths)) throw new Error('featured selection must be an array')
  const result: string[] = []
  const seen = new Set<string>()
  for (const value of paths) {
    if (typeof value !== 'string' || !index.byPath.has(value)) throw new Error(`invalid featured photo: ${String(value)}`)
    if (seen.has(value)) throw new Error(`duplicate featured photo: ${value}`)
    seen.add(value); result.push(value)
  }
  const destination = join(index.root, 'featured.json')
  await mkdir(dirname(destination), { recursive: true })
  const temporary = join(index.root, `.featured.json.${process.pid}.${Date.now()}.tmp`)
  const handle = await open(temporary, 'wx', 0o600)
  try {
    await handle.writeFile(`${JSON.stringify(result, null, 2)}\n`, 'utf8')
    await handle.sync()
  } finally {
    await handle.close()
  }
  await rename(temporary, destination)
  return result
}
