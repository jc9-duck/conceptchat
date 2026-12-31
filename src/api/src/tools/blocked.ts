/**
 * Refusing a request that names a blocked site (#262, docs/web-search-design.md):
 * the deployer's list, and for the user's own words the check of the sites
 * (#245). A name the model wrote is matched against the list only, never looked
 * up. Nothing here logs a name or a message.
 */
import { readFileSync } from 'node:fs'
import type { DomainCheck } from './domain-check'

export const DEFAULT_BLOCKED_MESSAGE = "That site isn't allowed here, so I didn't search for it."
/** The most names of one message that are looked up. The list is applied to all. */
export const MAX_LOOKUPS = 10
/** Written beside the function's code by infra/dev/api.tf. */
export const LIST_FILE = 'blocked-domains.json'

/** Dotted names, in an address or on their own. Not the part after an @ in an email address. */
const NAME =
  /(?<![\p{L}\p{M}\p{N}_.@-])(?:[\p{L}\p{M}\p{N}_-]+\.)+\p{L}[\p{L}\p{M}\p{N}-]+(?![\p{L}\p{M}\p{N}_-])/gu

/** The host names written in a text, as the URL parser writes them (xn--). */
export function namedHosts(text: string): string[] {
  const hosts = new Set<string>()
  for (const [name] of text.matchAll(NAME)) {
    try {
      hosts.add(new URL(`http://${name}`).hostname)
    } catch {
      // Not a host name.
    }
  }
  return [...hosts]
}

/** Whether a name is on the list, or under a name that is. */
export const listed = (hosts: readonly string[], blocked: readonly string[]) =>
  hosts.some((host) => blocked.some((domain) => host === domain || host.endsWith(`.${domain}`)))

/**
 * Whether the user's message names a blocked site. A listed name is looked up
 * nowhere. A check that fails or times out blocks nothing.
 */
export async function namesBlocked(text: string, blocked: readonly string[], check?: DomainCheck): Promise<boolean> {
  const hosts = namedHosts(text)
  if (listed(hosts, blocked)) return true
  if (!check || !hosts.length) return false
  try {
    return [...(await check(hosts.slice(0, MAX_LOOKUPS))).values()].includes('blocked')
  } catch {
    console.warn('search_check_failed: message')
    return false
  }
}

/** The deployer's list, or none if there is no file or it cannot be read. */
export function readBlockedList(file: URL): string[] {
  try {
    const list: unknown = JSON.parse(readFileSync(file, 'utf8'))
    if (Array.isArray(list) && list.every((item) => typeof item === 'string')) return list
  } catch (error) {
    if ((error as { code?: unknown }).code === 'ENOENT') return []
  }
  console.warn('search_check_failed: list')
  return []
}
