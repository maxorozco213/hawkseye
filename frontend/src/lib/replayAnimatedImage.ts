interface ReplayDependencies {
   fetchImage: typeof fetch
   createObjectURL: typeof URL.createObjectURL
   revokeObjectURL: typeof URL.revokeObjectURL
}

const browserDependencies: ReplayDependencies = {
   fetchImage: fetch,
   createObjectURL: URL.createObjectURL.bind(URL),
   revokeObjectURL: URL.revokeObjectURL.bind(URL),
}

export async function replayAnimatedImage(
   image: HTMLImageElement,
   dependencies: ReplayDependencies = browserDependencies
) {
   const source = image.currentSrc || image.src
   const response = await dependencies.fetchImage(source, {
      cache: 'force-cache',
   })
   if (!response.ok) return

   const replayURL = dependencies.createObjectURL(await response.blob())
   image.addEventListener(
      'load',
      () => dependencies.revokeObjectURL(replayURL),
      { once: true }
   )
   image.src = replayURL
}
