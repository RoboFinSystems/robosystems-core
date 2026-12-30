import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ElementBrowser } from '../components/ElementBrowser'

type MockClient = {
  listLibraryElements: ReturnType<typeof vi.fn>
  searchLibraryElements: ReturnType<typeof vi.fn>
}

const makeClient = (overrides: Partial<MockClient> = {}): MockClient => ({
  listLibraryElements: vi.fn().mockResolvedValue([]),
  searchLibraryElements: vi.fn().mockResolvedValue([]),
  ...overrides,
})

const baseProps = {
  graphId: 'library',
  taxonomyId: 'tax-1',
  selectedElementId: null,
  onSelectElement: vi.fn(),
}

describe('ElementBrowser', () => {
  it('shows loading state while the fetch is pending', () => {
    const client = makeClient({
      listLibraryElements: vi.fn(() => new Promise(() => {})),
    })

    render(<ElementBrowser {...baseProps} client={client as any} />)

    expect(screen.getByText(/loading…/i)).toBeInTheDocument()
  })

  it('shows empty-state message when no elements match', async () => {
    const client = makeClient()

    render(<ElementBrowser {...baseProps} client={client as any} />)

    await waitFor(() =>
      expect(
        screen.getByText(/no elements match these filters/i)
      ).toBeInTheDocument()
    )
    expect(client.listLibraryElements).toHaveBeenCalledWith(
      'library',
      expect.objectContaining({ taxonomyId: 'tax-1', limit: 50, offset: 0 })
    )
  })

  it('shows error alert when the fetch rejects', async () => {
    const client = makeClient({
      listLibraryElements: vi.fn().mockRejectedValue(new Error('boom')),
    })

    render(<ElementBrowser {...baseProps} client={client as any} />)

    await waitFor(() => expect(screen.getByText('boom')).toBeInTheDocument())
  })

  it('renders element rows when the fetch resolves with data', async () => {
    const client = makeClient({
      listLibraryElements: vi.fn().mockResolvedValue([
        {
          id: 'el-1',
          qname: 'us-gaap:Assets',
          name: 'Assets',
          classification: 'asset',
          elementType: 'monetary',
          isAbstract: false,
        },
      ]),
    })

    render(<ElementBrowser {...baseProps} client={client as any} />)

    await waitFor(() =>
      expect(screen.getByText('us-gaap:Assets')).toBeInTheDocument()
    )
    expect(screen.getByText('Assets')).toBeInTheDocument()
  })

  describe('paging', () => {
    // A server holding `count` elements, answering one page at a time.
    const clientWith = (count: number) =>
      makeClient({
        listLibraryElements: vi.fn(
          async (_graphId: string, { offset = 0, limit = 50 }) =>
            Array.from(
              { length: Math.max(0, Math.min(limit, count - offset)) },
              (_, i) => ({
                id: `el-${offset + i}`,
                qname: `x:E${offset + i}`,
                name: `Element ${offset + i}`,
                isAbstract: false,
              })
            )
        ),
      })
    const button = (name: RegExp) => screen.getByRole('button', { name })

    it('goes back from a short last page, where Next is off', async () => {
      render(<ElementBrowser {...baseProps} client={clientWith(60) as any} />)
      await screen.findByText('x:E0')
      fireEvent.click(button(/next/i))
      await screen.findByText('x:E59')
      expect(screen.getByText('51–60')).toBeInTheDocument()
      expect(button(/next/i)).toBeDisabled()

      fireEvent.click(button(/previous/i))
      await screen.findByText('x:E0')
      expect(button(/next/i)).toBeEnabled()
      expect(button(/previous/i)).toBeDisabled()
    })

    it('goes back from the empty page after an exact multiple', async () => {
      render(<ElementBrowser {...baseProps} client={clientWith(50) as any} />)
      await screen.findByText('x:E0')
      fireEvent.click(button(/next/i))
      await screen.findByText('No more elements.')
      expect(button(/next/i)).toBeDisabled()
      fireEvent.click(button(/previous/i))
      await screen.findByText('x:E0')
    })

    it('shows no pager when everything fits on one page', async () => {
      render(<ElementBrowser {...baseProps} client={clientWith(3) as any} />)
      await screen.findByText('x:E0')
      expect(screen.queryByRole('button', { name: /next/i })).toBeNull()
    })
  })
})
