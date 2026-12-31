import { useEffect, useState } from 'react'
import { codeFor, recordFailure } from '../diagnostics/log'

const MESSAGES = {
  checking: 'Checking API access…',
  verified: 'API access verified',
  failed: 'API access check failed',
}

/**
 * Calls the authenticated route once, to show that the API accepts this
 * session. The token goes only to the configured API, and no response detail or
 * error text is shown or logged.
 */
export function ApiStatus({
  apiUrl,
  getAccessToken,
}: {
  apiUrl: string
  getAccessToken: () => string | undefined
}) {
  const [status, setStatus] = useState<keyof typeof MESSAGES>('checking')

  useEffect(() => {
    let current = true
    const token = getAccessToken()
    let response: Response | undefined
    const check = async () => {
      if (!token) return false
      response = await fetch(`${apiUrl}/me`, {
        headers: { authorization: `Bearer ${token}` },
        // No cache mode: 'no-store' also stops the browser reusing the preflight.
        // The API's answers say no-store themselves.
        credentials: 'omit',
        signal: AbortSignal.timeout(10_000),
      })
      if (!response.ok) return false
      const body = (await response.json()) as { sub?: unknown }
      return typeof body.sub === 'string'
    }
    check()
      .catch(() => false)
      .then((ok) => {
        if (!current) return
        setStatus(ok ? 'verified' : 'failed')
        if (!ok && token) recordFailure('GET', '/me', codeFor(response), response)
      })
    return () => {
      current = false
    }
  }, [apiUrl, getAccessToken])

  // Only a failure needs the space; the rest is for screen readers.
  return (
    <p className={status === 'failed' ? 'api-status' : 'visually-hidden'} role="status">
      {MESSAGES[status]}
    </p>
  )
}
