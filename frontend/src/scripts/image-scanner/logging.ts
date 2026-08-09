const scanStartedAt = Date.now()

/** Format elapsed time since this scanner process started. */
function elapsedTime() {
   return `${((Date.now() - scanStartedAt) / 1000).toFixed(1)}s`
}

/** Write a timestamped high-level scanner message. */
export function logScan(message: string) {
   console.log(`[scan +${elapsedTime()}] ${message}`)
}

/** Throttle progress output to roughly twenty updates per phase. */
function shouldLogProgress(completed: number, total: number) {
   const interval = Math.max(1, Math.ceil(total / 20))
   return completed === 1 || completed === total || completed % interval === 0
}

/** Log a throttled percentage update for a scanner phase. */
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
