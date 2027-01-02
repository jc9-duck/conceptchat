// Renders a reply's markdown. The text is model output, so it is untrusted:
// react-markdown builds React elements and never sets HTML, raw HTML shows as
// text (no rehype-raw), images are never loaded, and only absolute web and mail
// links are followed.
import { Component, memo, useId, useRef, type ComponentProps, type ReactNode } from 'react'
import ReactMarkdown, { type Components, type ExtraProps } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { useHighlighted } from '../highlight/useHighlighted'
import { CopyButton } from './CopyButton'

/** An element's own props, without the syntax node react-markdown adds. */
function plain<P extends ExtraProps>(props: P) {
  const rest = { ...props }
  delete rest.node
  return rest
}

const SAFE_URL = /^(https?:\/\/|mailto:)/i
const safeUrl = (url: string) => (SAFE_URL.test(url) ? url : '')

/**
 * The language a fence names, or '' for none. A name the model made up is shown
 * only if it is short and plain.
 */
const LANGUAGE = /^language-([a-z0-9+#.-]{1,20})$/i

function CodeBlock({ node, children, ...props }: ComponentProps<'pre'> & ExtraProps) {
  const block = useRef<HTMLPreElement>(null)
  // Markdown puts one code element in a pre: its class names the language.
  const code = node?.children[0]?.type === 'element' ? node.children[0] : undefined
  const classes = code?.properties.className
  const language = (Array.isArray(classes) && LANGUAGE.exec(String(classes[0]))?.[1]) || ''
  const text = code?.children[0]?.type === 'text' ? code.children[0].value : ''
  const highlighted = useHighlighted(language.toLowerCase(), text)
  return (
    <div className="code-block">
      <div className="code-header">
        <span className="code-language">{language}</span>
        <CopyButton label="Copy code" getText={() => (block.current?.textContent ?? '').replace(/\n$/, '')} />
      </div>
      {/* Focusable so keyboard users can scroll long lines. */}
      <pre {...props} ref={block} tabIndex={0}>
        {highlighted ? <code>{highlighted}</code> : children}
      </pre>
    </div>
  )
}

/** A reply's headings sit under the message's "Assistant" heading. */
const heading =
  (Tag: 'h3' | 'h4' | 'h5' | 'h6') =>
  (props: ComponentProps<'h3'> & ExtraProps) => <Tag {...plain(props)} />

const components: Components = {
  h1: heading('h3'),
  h2: heading('h4'),
  h3: heading('h5'),
  h4: heading('h6'),
  h5: heading('h6'),
  h6: heading('h6'),
  pre: CodeBlock,
  // The title shows where a link really goes, whatever its words say.
  a: ({ href, children }) =>
    href ? (
      <a href={href} title={href} target="_blank" rel="noopener noreferrer nofollow">
        {children}
      </a>
    ) : (
      <>{children}</>
    ),
  img: ({ alt }) => <span className="image-omitted">[Image not shown{alt ? `: ${alt}` : ''}]</span>,
  // Task list boxes, as characters rather than unlabelled form controls.
  input: ({ checked }) => <span>{checked ? '☑' : '☐'}</span>,
  table: (props) => (
    <div className="table-scroll" tabIndex={0}>
      <table {...plain(props)} />
    </div>
  ),
}

/** Shows the reply as plain text if it cannot be rendered, such as if nested too deeply. */
class PlainOnFailure extends Component<{ text: string; children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    return this.state.failed ? <div className="message-text">{this.props.text}</div> : this.props.children
  }
}

/** Writes each link's address out, with nothing to click. */
const unlinkedComponents: Components = {
  ...components,
  a: ({ href, children }) => (
    <>
      {children}
      {href ? <span className="link-address"> ({href})</span> : null}
    </>
  ),
}

/**
 * Some models mark sources as 【server___tool†lines】, which means nothing to a
 * reader. Only marks that name one of our tools are removed.
 */
const TOOL_CITATION = /【[\w-]+___[\w-]+†[^】\n]*】/g

export const Markdown = memo(function Markdown({ text, unlinked }: { text: string; unlinked?: boolean }) {
  // Keeps footnote IDs from repeating between replies.
  const prefix = useId()
  return (
    <PlainOnFailure text={text}>
      <div className="markdown">
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          remarkRehypeOptions={{ clobberPrefix: prefix }}
          urlTransform={safeUrl}
          components={unlinked ? unlinkedComponents : components}
        >
          {text.replace(TOOL_CITATION, '')}
        </ReactMarkdown>
      </div>
    </PlainOnFailure>
  )
})
