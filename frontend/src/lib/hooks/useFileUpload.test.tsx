import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useFileUpload } from './useFileUpload'

function fileList(...files: File[]): FileList {
   return {
      ...files,
      length: files.length,
      item: (index: number) => files[index] ?? null,
   } as FileList
}

function nestedFile(name: string, path: string, type: string, size: number) {
   const file = new File([new Uint8Array(size)], name, { type })
   Object.defineProperty(file, 'webkitRelativePath', { value: path })
   return file
}

describe('useFileUpload', () => {
   const createObjectURL = vi.fn((file: File) => `blob:${file.name}`)
   const revokeObjectURL = vi.fn()

   beforeEach(() => {
      Object.defineProperties(URL, {
         createObjectURL: { configurable: true, value: createObjectURL },
         revokeObjectURL: { configurable: true, value: revokeObjectURL },
      })
      createObjectURL.mockClear()
      revokeObjectURL.mockClear()
   })

   it('builds a nested preview tree and summary', () => {
      const { result } = renderHook(() => useFileUpload())
      const photo = nestedFile(
         'lake.jpg',
         'washington/cascades/lake.jpg',
         'image/jpeg',
         2048
      )
      const sidecar = nestedFile(
         'lake.jpg.json',
         'washington/cascades/lake.jpg.json',
         'application/json',
         256
      )

      act(() => result.current.processFiles(fileList(photo, sidecar)))

      expect(result.current.previewStats).toEqual({
         photoCount: 1,
         folderCount: 2,
         totalSize: 2304,
      })
      expect(
         result.current.tree?.children
            .get('washington')
            ?.children.get('cascades')?.files
      ).toHaveLength(2)
      expect(createObjectURL).toHaveBeenCalledOnce()
      expect(result.current.formatBytes(1536)).toBe('1.5 KB')
   })

   it('revokes previews and resets state when cleared', () => {
      const { result } = renderHook(() => useFileUpload())
      const photo = nestedFile('portrait.png', 'portrait.png', 'image/png', 100)

      act(() => result.current.processFiles(fileList(photo)))
      act(() => result.current.clearFiles())

      expect(revokeObjectURL).toHaveBeenCalledWith('blob:portrait.png')
      expect(result.current.files).toBeNull()
      expect(result.current.tree).toBeNull()
      expect(result.current.previewStats.photoCount).toBe(0)
   })
})
