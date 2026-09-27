import { describe, expect, it, vi } from 'vitest'
import { replayAnimatedImage } from '../../src/lib/replayAnimatedImage'

describe('replayAnimatedImage', () => {
   it('restarts a cached animation with a fresh decoder URL', async () => {
      const contents = new Blob(['animated image'])
      const fetchImage = vi.fn().mockResolvedValue({ ok: true, blob: async () => contents })
      const createObjectURL = vi.fn().mockReturnValue('blob:replay')
      const revokeObjectURL = vi.fn()
      const image = document.createElement('img')
      image.src = '/hawk-low-poly-animated.webp'
      const source = image.currentSrc || image.src

      await replayAnimatedImage(image, { fetchImage, createObjectURL, revokeObjectURL })

      expect(fetchImage).toHaveBeenCalledWith(source, { cache: 'force-cache' })
      expect(image.src).toBe('blob:replay')
      image.dispatchEvent(new Event('load'))
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:replay')
   })
})
