/**
 * The check of the sites in search results (#245, docs/web-search-design.md):
 * Cloudflare's filtering DNS, and the registration date from the domain's
 * registry over RDAP. Only host names from search results, and from the user's
 * own message (#262, blocked.ts), are passed here, never one the model wrote. A pass means "not known bad", never "safe".
 *
 * Nothing here logs a host name: fixed codes only.
 */
import { isIP } from 'node:net'

/** `unchecked`: a check failed, timed out, or could not tell. */
export type Verdict = 'passed' | 'blocked' | 'unchecked'

export type DomainCheck = (hosts: readonly string[]) => Promise<Map<string, Verdict>>

export const DEFAULT_MIN_AGE_DAYS = 30
export const DNS_TIMEOUT_MS = 1_500
export const AGE_TIMEOUT_MS = 2_500
export const CACHE_MS = 10 * 60 * 1000
const MAX_CACHED = 500

/** IANA's list of which RDAP server answers for which top-level domain (RFC 9224). */
export const BOOTSTRAP_URL = 'https://data.iana.org/rdap/dns.json'
const BOOTSTRAP_MS = 24 * 60 * 60 * 1000

/** Unset or unreadable means the default, which is the strictest filter. */
export function settings(env: Record<string, string | undefined>) {
  const filter = env.WEB_SEARCH_DOMAIN_FILTER
  const days = env.WEB_SEARCH_MIN_DOMAIN_AGE_DAYS
  return {
    filter: filter === 'security' || filter === 'off' ? filter : ('family' as const),
    minAgeDays: days && /^\d+$/.test(days) ? Number(days) : DEFAULT_MIN_AGE_DAYS,
  }
}

/** A public name: not an IP address, and not a single label. */
const isName = (host: string) => !host.startsWith('[') && !isIP(host) && /^[a-z0-9_-]+(\.[a-z0-9_-]+)+$/.test(host)

/**
 * The names that may be the registered domain, longest first. No list of
 * suffixes is needed: a registry has nothing under a registered domain, so the
 * first one it knows is the domain. Asked the other way round, `co.uk` would
 * answer for every name under it.
 */
export function registrable(host: string): string[] {
  let labels = host.split('.')
  if (labels.length > 2 && labels[0] === 'www') labels = labels.slice(1)
  const names = [labels.slice(-2).join('.')]
  return labels.length > 2 ? [labels.slice(-3).join('.'), ...names] : names
}

export function domainChecker(
  env: Record<string, string | undefined>,
  fetchFn: typeof fetch = fetch,
  now: () => number = Date.now,
): DomainCheck {
  const { filter, minAgeDays } = settings(env)
  // In memory only, for this warm function. Unchecked is not kept: ask again.
  const cache = new Map<string, { verdict: Verdict; until: number }>()
  let bootstrap: { servers: Promise<Map<string, string>>; until: number } | undefined

  const getJson = async (url: string, accept: string, signal: AbortSignal) => {
    const response = await fetchFn(url, { headers: { accept }, signal, redirect: 'error' })
    return { status: response.status, body: response.ok ? ((await response.json()) as unknown) : undefined }
  }

  async function reputation(host: string): Promise<Verdict> {
    if (filter === 'off') return 'unchecked'
    try {
      const { body } = await getJson(
        `https://${filter}.cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=A`,
        'application/dns-json',
        AbortSignal.timeout(DNS_TIMEOUT_MS),
      )
      const { Status, Answer, Comment } = body as { Status?: unknown; Answer?: unknown; Comment?: unknown }
      const addresses = (Array.isArray(Answer) ? (Answer as { type?: unknown; data?: unknown }[]) : [])
        .filter((record) => record.type === 1)
        .map((record) => record.data)
      // A blocked name answers 0.0.0.0, with an Extended DNS Error (RFC 8914).
      if (addresses.includes('0.0.0.0') || /EDE\(1[567]\)/.test(JSON.stringify(Comment ?? ''))) return 'blocked'
      // A name with no address was not judged.
      return Status === 0 && addresses.length ? 'passed' : 'unchecked'
    } catch {
      console.warn('search_check_failed: dns')
      return 'unchecked'
    }
  }

  function rdapServers(): Promise<Map<string, string>> {
    if (bootstrap && bootstrap.until > now()) return bootstrap.servers
    const servers = getJson(BOOTSTRAP_URL, 'application/json', AbortSignal.timeout(AGE_TIMEOUT_MS)).then(({ body }) => {
      const found = new Map<string, string>()
      for (const [names, urls] of (body as { services: [string[], string[]][] }).services) {
        const url = urls.find((entry) => entry.startsWith('https://'))
        if (url) for (const name of names) found.set(name.toLowerCase(), url.endsWith('/') ? url : `${url}/`)
      }
      return found
    })
    bootstrap = { servers, until: now() + BOOTSTRAP_MS }
    // A failure is not kept.
    servers.catch(() => (bootstrap = undefined))
    return servers
  }

  /** When the domain was registered, or null if its registry does not say. */
  async function registeredAt(host: string): Promise<number | null> {
    const signal = AbortSignal.timeout(AGE_TIMEOUT_MS)
    const server = (await rdapServers()).get(host.slice(host.lastIndexOf('.') + 1))
    // Many country domains have no RDAP server listed.
    if (!server) return null
    for (const name of registrable(host)) {
      const { status, body } = await getJson(`${server}domain/${name}`, 'application/rdap+json', signal)
      // Not a registered domain at this length (some registries say 400): try a shorter one.
      if (status === 404 || status === 400) continue
      if (status !== 200) throw new Error('refused')
      const { events } = body as { events?: { eventAction?: unknown; eventDate?: unknown }[] }
      const date = events?.find((event) => event.eventAction === 'registration')?.eventDate
      const time = typeof date === 'string' ? Date.parse(date) : NaN
      return Number.isNaN(time) ? null : time
    }
    return null
  }

  async function age(host: string): Promise<Verdict> {
    if (!minAgeDays) return 'passed'
    try {
      const registered = await registeredAt(host)
      if (registered === null) return 'unchecked'
      return now() - registered < minAgeDays * 86_400_000 ? 'blocked' : 'passed'
    } catch {
      console.warn('search_check_failed: rdap')
      return 'unchecked'
    }
  }

  async function check(host: string): Promise<Verdict> {
    const name = host.replace(/\.$/, '')
    if (!isName(name)) return 'unchecked'
    const kept = cache.get(name)
    if (kept && kept.until > now()) return kept.verdict
    const dns = await reputation(name)
    // A blocked name goes no further.
    const old = dns === 'blocked' ? dns : await age(name)
    const verdict = dns === 'blocked' || old === 'blocked' ? 'blocked' : dns === 'passed' ? old : 'unchecked'
    if (verdict !== 'unchecked') {
      if (cache.size >= MAX_CACHED) cache.clear()
      cache.set(name, { verdict, until: now() + CACHE_MS })
    }
    return verdict
  }

  return async (hosts) =>
    new Map(await Promise.all([...new Set(hosts)].map(async (host) => [host, await check(host)] as const)))
}
