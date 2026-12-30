/** The parts of a markdown tree node this plugin reads. */
interface Node {
  type: string
  tagName?: string
  value?: string
  properties?: Record<string, unknown>
  children?: Node[]
}

const HTTP_URL = /^https?:\/\//i

/** What an image becomes: its alt text, linked to the source when that is a web address. */
function imageAsText(image: Node, insideLink: boolean): Node {
  const { src, alt } = image.properties ?? {}
  const text: Node = {
    type: 'text',
    value: typeof alt === 'string' && alt.trim() ? alt : 'image',
  }
  // A link cannot hold another link, so an image that is already one keeps
  // only its text.
  if (insideLink || typeof src !== 'string' || !HTTP_URL.test(src)) return text
  return {
    type: 'element',
    tagName: 'a',
    properties: { href: src, target: '_blank', rel: 'noopener noreferrer' },
    children: [text],
  }
}

function replaceImages(node: Node, insideLink: boolean): void {
  if (!node.children) return
  const inLink = insideLink || node.tagName === 'a'
  node.children = node.children.map((child) => {
    if (child.tagName === 'img') return imageAsText(child, inLink)
    replaceImages(child, inLink)
    return child
  })
}

/**
 * A rehype plugin for markdown we did not write (operator answers, stored
 * documents, memories, filing text): images render as text, so showing the
 * markdown requests nothing. Our own docs render theirs through DocsMarkdown.
 */
export function rehypeImagesAsText() {
  return (tree: Node) => replaceImages(tree, false)
}
