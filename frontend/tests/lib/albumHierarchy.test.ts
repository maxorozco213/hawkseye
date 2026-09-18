import { describe, expect, it } from 'vitest'
import { ancestorAlbumIDs, parentAlbumID } from '../../src/lib/albumHierarchy'

describe('album hierarchy', () => {
   it('finds the parent of a nested album', () => {
      expect(parentAlbumID('washington/cascades/lake-22')).toBe(
         'washington/cascades'
      )
   })

   it('does not invent a parent for a top-level album', () => {
      expect(parentAlbumID('portraits')).toBeUndefined()
   })

   it('returns ancestors from the root to the immediate parent', () => {
      expect(ancestorAlbumIDs('travel/washington/seattle')).toEqual([
         'travel',
         'travel/washington',
      ])
      expect(ancestorAlbumIDs('featured')).toEqual([])
   })
})
