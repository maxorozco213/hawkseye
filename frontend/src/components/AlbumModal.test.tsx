import { createRef } from 'react'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AlbumModal } from './AlbumModal'

const { post } = vi.hoisted(() => ({ post: vi.fn() }))

vi.mock('lib/httpClient', () => ({
   apiClient: { post },
}))

describe('AlbumModal', () => {
   beforeEach(() => post.mockReset().mockResolvedValue({}))

   it('does not render while closed', () => {
      render(
         <AlbumModal
            isOpen={false}
            isVisible={false}
            onClose={vi.fn()}
            firstFieldRef={createRef<HTMLElement>()}
         />
      )
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
   })

   it('submits album form data and supports cancellation', async () => {
      const user = userEvent.setup()
      const onClose = vi.fn()
      render(
         <AlbumModal
            isOpen
            isVisible
            onClose={onClose}
            firstFieldRef={createRef<HTMLElement>()}
         />
      )

      await user.type(screen.getByLabelText('Title'), 'Night Walks')
      await user.click(screen.getByRole('button', { name: 'Create album' }))

      expect(post).toHaveBeenCalledWith(
         '/albums',
         expect.any(FormData),
         expect.objectContaining({
            headers: { 'Content-Type': 'multipart/form-data' },
         })
      )
      const submitted = post.mock.calls[0][1] as FormData
      expect(submitted.get('album-title')).toBe('Night Walks')

      await user.click(screen.getByRole('button', { name: 'Cancel' }))
      expect(onClose).toHaveBeenCalledOnce()
   })
})
