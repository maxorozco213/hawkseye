export function validateExcludedDirectory(directory: string) {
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
