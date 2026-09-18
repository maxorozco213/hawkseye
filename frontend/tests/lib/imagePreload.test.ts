import { describe, expect, it, vi } from 'vitest'
import { preloadImage } from '../../src/lib/imagePreload'

class FakeImage extends EventTarget {
   static instances: FakeImage[] = []
   decoding = 'auto'
   src = ''

   constructor() {
      super()
      FakeImage.instances.push(this)
   }
}

describe('image preloading', () => {
   it('requests each image only once', () => {
      vi.stubGlobal('Image', FakeImage)
      const src = `/full-${crypto.randomUUID()}.jpg`

      preloadImage(src)
      preloadImage(src)

      expect(FakeImage.instances).toHaveLength(1)
      expect(FakeImage.instances[0].src).toBe(src)
      expect(FakeImage.instances[0].decoding).toBe('async')
   })

   it('allows a failed image to be retried', () => {
      vi.stubGlobal('Image', FakeImage)
      const src = `/failed-${crypto.randomUUID()}.jpg`

      preloadImage(src)
      FakeImage.instances.at(-1)?.dispatchEvent(new Event('error'))
      preloadImage(src)

      expect(FakeImage.instances.slice(-2)).toHaveLength(2)
   })

   it('ignores empty sources', () => {
      vi.stubGlobal('Image', FakeImage)
      const count = FakeImage.instances.length

      preloadImage('')

      expect(FakeImage.instances).toHaveLength(count)
   })
})
