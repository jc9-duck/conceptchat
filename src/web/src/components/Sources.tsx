// The source list under a reply that searched (#243). Always in view, the site
// first, and nothing in it can be clicked.
import { domainOf, type Search } from '../chat/sources'
import { visible } from '../chat/tools'

export function Sources({ searches }: { searches: Search[] }) {
  if (!searches.length) return null
  return (
    <div className="sources">
      <h3>Sources</h3>
      {searches.map(({ id, query, sources }) => (
        <div key={id}>
          <p className="sources-query">Search: {visible(query)}</p>
          <ol>
            {sources.map(({ url, title, publishedDate }, index) => (
              <li key={index}>
                {/* Isolated, so that no title's direction can reorder the site's name. */}
                <bdi className="source-domain" dir="ltr">
                  {domainOf(url)}
                </bdi>
                {title !== '' && (
                  <span className="source-title" dir="auto">
                    {visible(title)}
                  </span>
                )}
                {publishedDate && <span className="source-date">Published {visible(publishedDate)}</span>}
                <span className="source-address" dir="ltr">
                  {visible(url)}
                </span>
              </li>
            ))}
          </ol>
        </div>
      ))}
    </div>
  )
}
