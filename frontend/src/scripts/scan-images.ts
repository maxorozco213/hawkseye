import { runImageScan } from './image-scanner/run'

runImageScan().catch((error) => {
   console.error('Error scanning images:', error)
   process.exitCode = 1
})
