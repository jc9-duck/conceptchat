// The source list under a reply that searched (#243). Folded until asked for
// (#263), the site first. An address can be clicked only if the API says its site passed every
// check (#245), and that is never saved.
import { domainOf, type Search } from '../chat/sources'
import { visible } from '../chat/tools'

export function Sources({ searches }: { searches: Search[] }) {
  if (!searches.length) return null
  return (
    <details className="sources">
      <summary>Sources ({searches.reduce((total, { sources }) => total + sources.length, 0)})</summary>
      <p className="sources-note">
        A link can be clicked only if automated checks found nothing against its site. That does not mean it is safe.
      </p>
      {searches.map(({ id, query, sources }) => (
        <div key={id}>
          <p className="sources-query">Search: {visible(query)}</p>
          <ol>
            {sources.map(({ url, title, publishedDate, checked }, index) => (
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
                {/* The address is the link's text: what is read is where it goes. */}
                {checked === true && /^https?:\/\//.test(url) ? (
                  <a className="source-address" dir="ltr" href={url} target="_blank" rel="noopener noreferrer">
                    {visible(url)}
                  </a>
                ) : (
                  <>
                    <span className="source-address" dir="ltr">
                      {visible(url)}
                    </span>
                    <span className="source-unchecked">Not checked</span>
                  </>
                )}
              </li>
            ))}
          </ol>
        </div>
      ))}
    </details>
  )
}
