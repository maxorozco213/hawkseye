function validateExcludedDirectory(directory: string) {
  const segments = directory.split('/')
  if (
    directory.startsWith('/') ||
    directory.endsWith('/') ||
    directory.includes('\\') ||
    directory.includes('\0') ||
    segments.length < 2 ||
    segments.some((segment) => segment === '' || segment === '.' || segment === '..')
  ) {
    throw new Error(`invalid excluded photo subfolder: ${directory}`)
  }
}

export function parseExcludedDirectories(value: string | undefined): string[] {
  const directories = (value ?? '')
    .split(/\r?\n/)
    .map((directory) => directory.trim())
    .filter(Boolean)
  for (const directory of directories) validateExcludedDirectory(directory)
  return [...new Set(directories)]
    .sort((left, right) => left.length - right.length || left.localeCompare(right))
    .filter((candidate, index, all) => !all.slice(0, index).some((parent) => (
      candidate.startsWith(`${parent}/`)
    )))
}

export function pathIsExcluded(
  sourcePath: string,
  excludedDirectories: ReadonlySet<string>,
): boolean {
  for (const directory of excludedDirectories) {
    if (sourcePath === directory || sourcePath.startsWith(`${directory}/`)) return true
  }
  return false
}
