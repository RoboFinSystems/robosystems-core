import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ReactElement } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// The suite aliases react-markdown to a mock; what an image renders as needs
// the real one.
vi.mock(
  'react-markdown',
  () =>
    // @ts-ignore: by path, because the package name resolves to the mock
    import('../../node_modules/react-markdown/index.js')
)
vi.mock('@robosystems/client/clients', () => ({
  clients: { operator: { executeQuery: vi.fn() } },
}))

import { clients } from '@robosystems/client/clients'
import { ConsoleMarkdown } from '../../components/console/ConsoleMarkdown'
import { ReportChat } from '../../components/report-chat/ReportChat'
import { ChatMessage } from '../../ui-components/chat/ChatMessage'
import { MarkdownProse } from '../../ui-components/MarkdownProse'

const SRC = 'https://images.example.test/chart.png'

async function renderReportChat(markdown: string) {
  vi.mocked(clients.operator.executeQuery).mockResolvedValue({
    content: markdown,
  } as any)
  const view = render(
    <ReportChat
      graphId="kg1"
      anchorNote=""
      examples={['Show cash']}
      defaultOpen
    />
  )
  fireEvent.click(screen.getByText('Show cash'))
  await waitFor(() => expect(view.container.textContent).toContain('Before'))
  return view.container
}

const direct = (element: ReactElement) => render(element).container

const RENDERERS: [string, (markdown: string) => Promise<HTMLElement>][] = [
  ['ConsoleMarkdown', async (md) => direct(<ConsoleMarkdown content={md} />)],
  ['MarkdownProse', async (md) => direct(<MarkdownProse>{md}</MarkdownProse>)],
  [
    'ChatMessage',
    async (md) =>
      direct(<ChatMessage message={{ user: 'Agent', text: md } as any} />),
  ],
  ['ReportChat', renderReportChat],
]

describe.each(RENDERERS)('images in %s', (_name, renderMarkdown) => {
  beforeEach(() => vi.clearAllMocks())

  it('renders a remote image as its alt text, linked to the source', async () => {
    const container = await renderMarkdown(`Before ![Cash by month](${SRC})`)
    expect(container.querySelector('img')).toBeNull()
    const link = screen.getByRole('link', { name: 'Cash by month' })
    expect(link).toHaveAttribute('href', SRC)
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
  })

  it('names an image without alt text, so its link can be seen', async () => {
    const container = await renderMarkdown(`Before ![ ](${SRC})`)
    expect(container.querySelector('img')).toBeNull()
    expect(screen.getByRole('link', { name: 'image' })).toHaveAttribute(
      'href',
      SRC
    )
  })

  it('covers reference-style images', async () => {
    const container = await renderMarkdown(`Before ![Chart][c]\n\n[c]: ${SRC}`)
    expect(container.querySelector('img')).toBeNull()
    expect(screen.getByRole('link', { name: 'Chart' })).toBeInTheDocument()
  })

  it.each(['/chart.png', '//images.example.test/c.png', 'data:image/png,AA'])(
    'shows only the alt text for %s',
    async (src) => {
      const container = await renderMarkdown(`Before ![Chart](${src})`)
      expect(container.querySelector('img, a')).toBeNull()
      expect(container.textContent).toContain('Before Chart')
    }
  )

  it('keeps the outer link of an image that is a link', async () => {
    const container = await renderMarkdown(
      `Before [![Chart](${SRC})](https://example.test/page)`
    )
    expect(container.querySelector('img')).toBeNull()
    const links = container.querySelectorAll('a')
    expect(links).toHaveLength(1)
    expect(links[0]).toHaveAttribute('href', 'https://example.test/page')
    expect(links[0]).toHaveTextContent('Chart')
  })
})
