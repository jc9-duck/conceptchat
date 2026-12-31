// The main page for signed-out visitors (#283): sign-in first, then what the
// project is. It largely follows the README. Every sentence describes what the
// app does, or says that it has not been tried; change it when that changes,
// and keep the welcome (components/Welcome.tsx) in step.
import type { ReactNode } from 'react'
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

/** `children` is the sign-in block, which stays at the top. */
export function MainPage({ children }: { children: ReactNode }) {
  return (
    <main className="landing">
      <div className="landing-top">
        <h1 className="landing-title">ConceptChat</h1>
        <p>A proof of concept: chat with open-weight AI models, built on AWS.</p>
        <div className="landing-sign-in">{children}</div>
        <ThemeButton />
      </div>

      <section aria-labelledby="about-project">
        <h2 id="about-project">What this is</h2>
        <p>
          ConceptChat is an open-source project by an individual. It shows one way to run a ChatGPT- or Claude-style chat
          without relying on closed consumer AI products. It is for learning and demonstration, not a commercial product
          or service.
        </p>
        <p>
          You pick a model and chat. You can save a conversation or add a memory if you choose. A copy may also offer
          tools and web search, which stay off until you turn them on and ask before each use.
        </p>
      </section>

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

      <section aria-labelledby="about-access">
        <h2 id="about-access">Who can sign in</h2>
        <p>
          Only accounts that whoever runs this copy has approved. There is no public sign-up, and you sign in with Google,
          so the app has no password for you.
        </p>
      </section>

      <section aria-labelledby="about-data">
        <h2 id="about-data">Your data</h2>
        <ul>
          <li>
            Zero Data Retention is on for every new conversation: the app does not save that conversation. If you turn it
            off, the conversation is saved, encrypted with a key for your account. It is not end-to-end encrypted: the
            server reads your messages.
          </li>
          <li>A memory you add is saved either way, until you delete it.</li>
          <li>
            Some records are still kept, such as your sign-in record (name, email address, and Google picture address),
            usage details without your messages, request logs, and a short sample of web requests with IP addresses.
          </li>
          <li>Amazon Bedrock processes every message, and AWS may check it automatically for abuse.</li>
          <li>
            Zero Data Retention does not cover tools or web search. What you approve is sent to the tool’s server or to
            AWS’s web search service.
          </li>
        </ul>
        <p>
          <Out href={file('docs/data-kept.md')}>What is and is not kept</Out>
        </p>
      </section>

      <section aria-labelledby="about-limits">
        <h2 id="about-limits">Models, cost, and limits</h2>
        <ul>
          <li>
            Only open-weight models, meaning the model itself can be downloaded. That is not always open source: some
            licenses restrict use.
          </li>
          <li>
            Models are found and tested automatically on Amazon Bedrock. Expensive ones are left out, and their licenses
            have not been reviewed one by one.
          </li>
          <li>
            Everyone shares a limit of 100 chats a day and 2,000 a month (UTC), and each account has a one-time spending
            budget. Whoever runs this copy can change both.
          </li>
          <li>Running your own copy can cost you money, and these limits are not a cap on your AWS bill.</li>
        </ul>
      </section>

      <section aria-labelledby="about-care">
        <h2 id="about-care">Before you use it</h2>
        <ul>
          <li>Replies can be wrong or made up, even when they sound sure. Check anything that matters.</li>
          <li>Web search results are written by strangers and can be wrong or hostile.</li>
          <li>
            Not everything has been tried live, including keeping two users’ data apart, saving across two devices, and
            the spending limits. <Out href={`${REPOSITORY}#readme`}>See what is not yet proven</Out>. Don’t enter
            anything sensitive.
          </li>
        </ul>
      </section>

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
        <p>Models and other third-party parts have their own license terms.</p>
        <Version />
      </footer>
    </main>
  )
}
