// The pages a reply's searches used (#243). The addresses and titles were
// written by strangers: they are shown as text, and never as anything to click.
import { SEARCH_ID, visible, type Source, type ToolStep } from './tools'

export interface Search {
  id: string
  query: string
  sources: Source[]
}

/** Each search that gave something to cite, in order. The model numbers its results the same way. */
export const searchesOf = (steps: ToolStep[]): Search[] =>
  steps.flatMap(({ calls, results }) =>
    calls.flatMap(({ id, server, input }) => {
      const sources = server === SEARCH_ID ? results.find((result) => result.id === id)?.sources : undefined
      const query = typeof input.query === 'string' ? input.query : ''
      return sources?.length ? [{ id, query, sources }] : []
    }),
  )

/**
 * The site an address goes to, as the browser reads it: what comes before an
 * `@` is not it, and other alphabets come out as xn--.
 */
export function domainOf(url: string): string {
  try {
    const { protocol, host } = new URL(url)
    if ((protocol === 'http:' || protocol === 'https:') && host) return host
  } catch {
    // Not an address.
  }
  return 'Unknown site'
}

/** Copied with a reply: AWS requires the citations in any output that uses a result. */
export const sourcesText = (searches: Search[]) =>
  searches
    .map(({ query, sources }) =>
      [
        `Sources for the search "${visible(query)}":`,
        ...sources.map(({ url, title, publishedDate }, index) => {
          const named = [domainOf(url), visible(title).replace(/\s+/g, ' '), publishedDate && `published ${visible(publishedDate)}`]
          return `${index + 1}. ${named.filter(Boolean).join(' - ')}\n   ${visible(url)}`
        }),
      ].join('\n'),
    )
    .join('\n\n')
