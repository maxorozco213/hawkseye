const scanStartedAt = Date.now()

function elapsedTime() {
   return `${((Date.now() - scanStartedAt) / 1000).toFixed(1)}s`
}

export function logScan(message: string) {
   console.log(`[scan +${elapsedTime()}] ${message}`)
}

function shouldLogProgress(completed: number, total: number) {
   const interval = Math.max(1, Math.ceil(total / 20))
   return completed === 1 || completed === total || completed % interval === 0
}

export function logProgress(
   phase: string,
   completed: number,
   total: number,
   currentItem?: string
) {
   if (!shouldLogProgress(completed, total)) return
   const percent = total === 0 ? 100 : Math.round((completed / total) * 100)
   const item = currentItem ? ` — ${currentItem}` : ''
   logScan(`${phase}: ${completed}/${total} (${percent}%)${item}`)
}
