import { realpath, stat } from 'node:fs/promises'
import { extname, isAbsolute, join, relative, sep } from 'node:path'
import { pathIsExcluded } from './exclusions.js'
import { supportedExtensions } from './scanner/constants.js'
import { discoverImages } from './scanner.js'

export async function selectedPhotoPaths(
  root: string,
  targets: string[],
  ignoredDirectories: ReadonlySet<string> = new Set(),
): Promise<string[]> {
  if (targets.length === 0) throw new Error('at least one photo path is required')
  const resolvedRoot = await realpath(root)
  const paths = new Set<string>()
  for (const value of [...new Set(targets)].sort((left, right) => left.localeCompare(right))) {
    const target = value.replace(/\/+$/, '')
    if (isAbsolute(target) || target.includes('\\') || target.includes('\0') ||
      target.split('/').some((part) => !part || part.startsWith('.'))) {
      throw new Error(`invalid photo path: ${target}`)
    }
    if (pathIsExcluded(target, ignoredDirectories)) throw new Error(`photo path is excluded: ${target}`)
    const path = join(root, target)
    const resolved = relative(resolvedRoot, await realpath(path))
    if (resolved === '..' || resolved.startsWith(`..${sep}`) || isAbsolute(resolved)) {
      throw new Error(`photo path is outside the photo root: ${target}`)
    }
    const details = await stat(path)
    if (details.isDirectory()) {
      for (const image of await discoverImages(path, root, ignoredDirectories)) paths.add(image)
    } else if (details.isFile() && supportedExtensions.has(extname(target).toLowerCase())) {
      paths.add(path)
    } else {
      throw new Error(`target is not a photo file or directory: ${target}`)
    }
  }
  return [...paths].sort((left, right) => left.localeCompare(right))
}
