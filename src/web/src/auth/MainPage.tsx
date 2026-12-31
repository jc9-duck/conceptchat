// The main page for signed-out visitors (#283): sign-in first, then what the
// project is. The text is docs/about.md (#291), which the README also carries;
// change it there, and keep the welcome (components/Welcome.tsx) in step.
import type { ReactNode } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
// The one copy of the description (#291).
import about from '../../../../docs/about.md?raw'
// The one copy of the diagram (#289): Vite puts it in the site's own assets.
import diagram from '../../../../docs/architecture/implemented.svg?url'
import { ThemeButton } from '../components/ThemeButton'
import { Version } from '../Version'

const REPOSITORY = 'https://github.com/jc9-duck/conceptchat'
const file = (path: string) => `${REPOSITORY}/blob/main/${path}`

function Out({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  )
}

// react-markdown builds elements and no HTML string; raw HTML is not rendered.
const markdown: Components = { a: ({ href = '', children }) => <Out href={href}>{children}</Out> }

// The text above the first heading, then one part per `##` heading.
const [intro, ...parts] = about.split(/^## /m)
const [first, ...rest] = parts.map((part) => {
  const [title, ...body] = part.split('\n')
  return { title, id: `about-${title.toLowerCase().replace(/[^a-z]+/g, '-')}`, body: body.join('\n') }
})

function Section({ title, id, body }: { title: string; id: string; body: string }) {
  return (
    <section aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      <ReactMarkdown components={markdown}>{body}</ReactMarkdown>
    </section>
  )
}

/** `children` is the sign-in block, which stays at the top. */
export function MainPage({ children }: { children: ReactNode }) {
  return (
    <main className="landing">
      <div className="landing-top">
        <h1 className="landing-title">ConceptChat</h1>
        <ReactMarkdown components={markdown}>{intro}</ReactMarkdown>
        <div className="landing-sign-in">{children}</div>
        <ThemeButton />
      </div>

      <Section {...first} />

      <section aria-labelledby="about-architecture">
        <h2 id="about-architecture">How it is built</h2>
        <p>
          What the project’s code creates on AWS. A copy may leave parts out, such as tools and web search. Select the
          diagram to open it full size.
        </p>
        <a className="landing-diagram" href={diagram} target="_blank" rel="noreferrer">
          <img
            src={diagram}
            width={1572}
            height={1013}
            alt="Architecture diagram, full size. The browser loads the app through CloudFront and signs in with Google through Cognito. API Gateway passes requests to Lambda functions, which call open-weight models on Amazon Bedrock and keep each user’s saved data in DynamoDB and S3, encrypted with a KMS key for that user. If turned on, approved tool calls and web searches go through an AgentCore Gateway."
          />
        </a>
        <p>
          <Out href={file('docs/architecture/README.md#text-version')}>The diagram as text</Out>
        </p>
      </section>

      {rest.map((section) => (
        <Section key={section.id} {...section} />
      ))}

      <footer className="landing-footer">
        <nav aria-label="Project links">
          <ul>
            <li>
              <Out href={REPOSITORY}>Code on GitHub</Out>
            </li>
            <li>
              <Out href={file('infra/README.md#deploy-your-own-copy')}>Run your own copy</Out>
            </li>
            <li>
              <Out href={`${REPOSITORY}/security/policy`}>Report a security problem</Out>
            </li>
            <li>
              <Out href={file('LICENSE')}>MIT license</Out>
            </li>
          </ul>
        </nav>
        <Version />
      </footer>
    </main>
  )
}
