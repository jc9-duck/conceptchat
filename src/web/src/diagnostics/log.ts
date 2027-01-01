// The last few failed API requests, for a report the user can copy (#233).
// Held in this tab's memory only: never stored or sent.
//
// A record is built from fixed words, a status number and an ID in one exact
// shape. Nothing else from a request or reply has anywhere to go: no address,
// body, header, or error text. Keep it that way.

const MAX_FAILURES = 10

export type Method = 'GET' | 'PUT' | 'POST' | 'DELETE'

/** Route shapes, never addresses: an address can hold an ID. */
export type Route =
  | '/me'
  | '/models'
  | '/chat'
  | '/conversations'
  | '/conversations/{id}'
  | '/memories'
  | '/memories/{id}'
  | '/instructions'
  | '/projects'
  | '/projects/{id}'

/** The codes the app itself uses. Anything else is reported as `failed`. */
const CODES = [
  'broken',
  'budget_used',
  'day_limit',
  'delete_incomplete',
  'disabled',
  'expired',
  'failed',
  'integrity_failed',
  'invalid_request',
  'limit_reached',
  'model_unavailable',
  'month_limit',
  'network',
  'not_found',
  'not_verified',
  'project_not_found',
  'saving_unavailable',
  'throttled',
  'timeout',
  'tools_unavailable',
  'unauthorized',
  'unavailable',
  'version_conflict',
]

/** API Gateway's request ID is a UUID. Any other shape is left out. */
const REQUEST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface Failure {
  at: string
  method: Method
  route: Route
  /** Absent when no response arrived. */
  status?: number
  code: string
  requestId?: string
}

let failures: readonly Failure[] = []
const listeners = new Set<() => void>()

const set = (next: readonly Failure[]) => {
  failures = next
  listeners.forEach((listener) => listener())
}

export function recordFailure(method: Method, route: Route, code: string, response?: Response) {
  const id = response?.headers.get('x-amzn-requestid')
  const failure: Failure = {
    at: new Date().toISOString(),
    method,
    route,
    ...(response && { status: response.status }),
    code: CODES.includes(code) ? code : 'failed',
    ...(id && REQUEST_ID.test(id) && { requestId: id }),
  }
  set([...failures, failure].slice(-MAX_FAILURES))
}

/** For a route whose failures carry no code the app reads. */
export function codeFor(response: Response | undefined) {
  if (!response) return 'network'
  const { status } = response
  if (status === 401 || status === 403) return 'unauthorized'
  if (status === 429) return 'throttled'
  if (status === 503) return 'unavailable'
  if (status === 504) return 'timeout'
  return 'failed'
}

export const getFailures = () => failures
export const clearFailures = () => set([])
export const subscribeFailures = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Exactly what Copy puts on the clipboard. */
export const reportOf = (version: string, list: readonly Failure[]) =>
  [
    `ConceptChat ${version}`,
    ...list.map(({ at, method, route, status, code, requestId }) =>
      [at, method, route, status ?? 'no response', code, requestId && `request ${requestId}`].filter(Boolean).join(' '),
    ),
  ].join('\n')
