import { useEffect, useSyncExternalStore, type ReactNode } from 'react'
import { ThemeButton } from '../components/ThemeButton'
import { Version } from '../Version'
import { GoogleSignInButton } from './GoogleSignInButton'
import { MainPage } from './MainPage'
import type { AuthSession, AuthState, Notice } from './session'

export interface Account {
  label: string
  /** The Google profile picture's address, already checked. */
  picture?: string
  onSignOut: () => void
  /** The current access token, for calls to the API only. */
  getAccessToken: () => string | undefined
  /** The current ID token, which unlocks the user's own saved conversations. */
  getIdToken: () => string | undefined
}

const NOTICES: Record<Notice, string> = {
  'not-allowed': 'This account isn’t allowed to use ConceptChat. You can try another Google account.',
  failed: 'Sign-in didn’t complete. Please try again.',
  expired: 'Your session has ended. Sign in again.',
  unavailable: 'We couldn’t reach the sign-in service. Check your connection, then reload the page.',
}

/** Renders its children only while there is a session. */
export function AuthGate({
  session,
  children,
}: {
  session: AuthSession | null
  children: (account: Account) => ReactNode
}) {
  if (!session) {
    return (
      <MainPage>
        <p role="alert">Sign-in isn’t set up for this copy of ConceptChat.</p>
      </MainPage>
    )
  }
  return <SessionGate session={session}>{children}</SessionGate>
}

function SessionGate({ session, children }: { session: AuthSession; children: (account: Account) => ReactNode }) {
  const state: AuthState = useSyncExternalStore(session.subscribe, session.getState)

  useEffect(() => {
    void session.start()
  }, [session])

  if (state.status === 'signed-in') {
    return children({
      label: state.user.label,
      picture: state.user.picture,
      onSignOut: () => void session.signOut(),
      getAccessToken: session.getAccessToken,
      getIdToken: session.getIdToken,
    })
  }

  if (state.status === 'loading') {
    return (
      <CheckingPage>
        <p role="status">Checking your session…</p>
      </CheckingPage>
    )
  }

  return (
    <MainPage>
      {state.notice && (
        <p className="notice" role="alert">
          {NOTICES[state.notice]}
        </p>
      )}
      <p>Access is limited to approved demo accounts.</p>
      <GoogleSignInButton onClick={() => void session.signIn()} />
    </MainPage>
  )
}

/** Short, so that a signed-in user does not see the main page flash by. */
function CheckingPage({ children }: { children: ReactNode }) {
  return (
    <main className="sign-in">
      <h1 className="brand">ConceptChat</h1>
      {children}
      <Version />
      <ThemeButton />
    </main>
  )
}
