import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const missing = ['tsx', 'sharp'].filter((dependency) => {
  try {
    require.resolve(dependency)
    return false
  } catch {
    return true
  }
})

if (missing.length) {
  console.error('Publisher UI dependencies are missing. Run: pnpm --dir infra/publisher-ui install --frozen-lockfile')
  process.exitCode = 1
}
