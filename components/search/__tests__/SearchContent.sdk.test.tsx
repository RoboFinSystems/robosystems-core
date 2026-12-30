// Search responses that land after the graph changed, against the real
// @robosystems/client.
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { json, stubFetch, type FetchStub } from '../../../test/sdk-fetch'

let currentGraphId = 'kgA'
vi.mock('../../../contexts', () => ({
  useGraphContext: () => ({ state: { currentGraphId } }),
}))
vi.mock('../../RepositoryGuard', () => ({
  useIsRepository: () => ({ isRepository: false }),
}))

import { SearchContent } from '../SearchContent'

const CONFIG = {
  title: 'Document Search',
  description: 'Search documents',
  placeholder: 'Search documents...',
}

const hit = (title: string) => ({
  document_id: `doc-${title}`,
  document_title: title,
  section_label: null,
  source_type: 'uploaded_doc',
  entity_ticker: null,
  form_type: null,
  fiscal_year: null,
  tags: [],
  score: 0.9,
  snippet: `${title} snippet`,
})

let net: FetchStub
let releaseA: () => void = () => undefined
beforeEach(() => {
  currentGraphId = 'kgA'
  net = stubFetch((req) => {
    if (req.url.includes('/search')) {
      const graph = req.url.includes('/kgA/') ? 'kgA' : 'kgB'
      const body = json(200, {
        hits: [hit(`Policy on ${graph}`)],
        total: 1,
        query: 'policy',
      })
      if (graph === 'kgA') {
        return new Promise<Response>((resolve) => {
          releaseA = () => resolve(body)
        })
      }
      return body
    }
    return json(200, { documents: [], total: 0 })
  })
})

describe('SearchContent across a graph switch', () => {
  it("drops the previous graph's results when they land late", async () => {
    const { rerender } = render(<SearchContent config={CONFIG} />)
    fireEvent.change(screen.getByPlaceholderText(/Search/), {
      target: { value: 'policy' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Search' }))
    await waitFor(() =>
      expect(net.requests('POST', '/kgA/').length).toBeGreaterThan(0)
    )

    currentGraphId = 'kgB'
    rerender(<SearchContent config={CONFIG} />)
    releaseA()
    await new Promise((r) => setTimeout(r, 30))

    expect(screen.queryByText('Policy on kgA')).toBeNull()
  })
})

describe('SearchContent paging', () => {
  it('pages through the search on screen, not the text typed since', async () => {
    const bodies: any[] = []
    net.setHandler(async (req) => {
      if (!req.url.includes('/search')) {
        return json(200, { documents: [], total: 0 })
      }
      const body = await req.clone().json()
      bodies.push(body)
      return json(200, {
        hits: [hit(`${body.query} ${body.offset}`)],
        total: 45,
        query: body.query,
      })
    })
    render(<SearchContent config={{ ...CONFIG, showFilters: true }} />)
    const box = screen.getByPlaceholderText(CONFIG.placeholder)
    const type = screen.getByLabelText('Source Type')
    fireEvent.change(box, { target: { value: 'leases' } })
    fireEvent.change(type, { target: { value: 'uploaded_doc' } })
    fireEvent.keyDown(box, { key: 'Enter' })
    await screen.findByText('Page 1 of 3')

    fireEvent.change(box, { target: { value: 'goodwill' } })
    fireEvent.change(type, { target: { value: 'memory' } })
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    await screen.findByText('Page 2 of 3')
    expect(bodies[1]).toMatchObject({
      query: 'leases',
      source_type: 'uploaded_doc',
      offset: 20,
    })

    fireEvent.keyDown(box, { key: 'Enter' })
    await screen.findByText('Page 1 of 3')
    expect(bodies[2]).toMatchObject({
      query: 'goodwill',
      source_type: 'memory',
      offset: 0,
    })
  })
})
