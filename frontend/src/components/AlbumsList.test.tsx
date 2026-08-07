import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { AlbumsList } from './AlbumsList'

describe('AlbumsList', () => {
   it('renders albums and starts album creation', async () => {
      const user = userEvent.setup()
      const onCreateClick = vi.fn()
      render(
         <AlbumsList
            albums={[
               {
                  id: 'seattle',
                  data: {
                     title: 'Seattle',
                     date: new Date('2026-07-04T12:00:00Z'),
                     description: 'Summer trip',
                  },
               },
            ]}
            onCreateClick={onCreateClick}
         />
      )

      expect(screen.getByText('Seattle')).toBeInTheDocument()
      expect(screen.getByText(/Summer trip/)).toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: 'Create' }))
      expect(onCreateClick).toHaveBeenCalledOnce()
   })

   it('shows guidance when there are no albums', () => {
      render(<AlbumsList albums={[]} onCreateClick={vi.fn()} />)
      expect(screen.getByText('No albums yet.')).toBeInTheDocument()
   })
})
