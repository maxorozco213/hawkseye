import { runImageScan } from './image-scanner/run'

// Run the scanner CLI and surface failures through the process exit code.
runImageScan().catch((error) => {
   console.error('Error scanning images:', error)
   process.exitCode = 1
})
