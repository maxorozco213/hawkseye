import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useModal } from './useModal'

describe('useModal', () => {
   beforeEach(() => {
      vi.useFakeTimers()
      vi.stubGlobal(
         'requestAnimationFrame',
         (callback: FrameRequestCallback) => {
            callback(0)
            return 1
         }
      )
   })

   afterEach(() => vi.useRealTimers())

   it('opens, focuses its first field, and restores trigger focus on close', () => {
      const field = document.createElement('input')
      const trigger = document.createElement('button')
      document.body.append(field, trigger)
      const { result } = renderHook(() => useModal())
      result.current.firstFieldRef.current = field
      result.current.triggerRef.current = trigger

      act(() => result.current.openModal())
      expect(result.current.isOpen).toBe(true)
      expect(result.current.isVisible).toBe(true)
      expect(field).toHaveFocus()

      act(() => {
         result.current.closeModal()
         vi.advanceTimersByTime(200)
      })
      expect(result.current.isOpen).toBe(false)
      expect(trigger).toHaveFocus()
   })

   it('closes an open modal with Escape', () => {
      const { result } = renderHook(() => useModal())
      act(() => result.current.openModal())

      act(() => {
         window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
         vi.advanceTimersByTime(200)
      })

      expect(result.current.isOpen).toBe(false)
   })
})
