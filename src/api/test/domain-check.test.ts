import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { AGE_TIMEOUT_MS, BOOTSTRAP_URL, CACHE_MS, domainChecker, registrable, settings } from '../src/tools/domain-check'

const NOW = Date.parse('2026-12-30T12:00:00Z')
const OLD = '1995-08-14T04:00:00Z'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
const bootstrap = json.bind(null, {
  services: [
    [['com'], ['https://rdap.test/com/']],
    [['uk'], ['http://plain.test/', 'https://rdap.test/uk']],
  ],
})
const registered = (date: string) => json({ events: [{ eventAction: 'registration', eventDate: date }] })
const address = (data: string, comment?: string[]) =>
  json({ Status: 0, Answer: [{ type: 1, data }], ...(comment && { Comment: comment }) })

interface Fake {
  dns?: (host: string) => Response
  rdap?: (name: string) => Response
}

function fake({ dns = () => address('192.0.2.1'), rdap = () => registered(OLD) }: Fake = {}) {
  return vi.fn(async (input: string | URL | Request) => {
    const url = String(input)
    if (url === BOOTSTRAP_URL) return bootstrap()
    if (url.includes('/dns-query')) return dns(new URL(url).searchParams.get('name')!)
    return rdap(url.split('/domain/')[1]!)
  })
}

const checker = (fetchFn: ReturnType<typeof fake>, env: Record<string, string> = {}, now = () => NOW) =>
  domainChecker(env, fetchFn as unknown as typeof fetch, now)
const verdict = async (check: ReturnType<typeof checker>, host: string) => (await check([host])).get(host)
const asked = (fetchFn: ReturnType<typeof fake>) => fetchFn.mock.calls.map(([url]) => String(url))

const logged: unknown[][] = []
beforeEach(() => {
  logged.length = 0
  for (const method of ['log', 'warn', 'error'] as const) {
    vi.spyOn(console, method).mockImplementation((...args) => void logged.push(args))
  }
})
afterEach(() => {
  // Fixed codes only: no host name.
  expect(JSON.stringify(logged)).not.toMatch(/example|\.com|\.uk/)
  vi.restoreAllMocks()
})

describe('settings', () => {
  test('default to the family filter and 30 days, also when unreadable', () => {
    for (const env of [{}, { WEB_SEARCH_DOMAIN_FILTER: 'none', WEB_SEARCH_MIN_DOMAIN_AGE_DAYS: '-1' }]) {
      expect(settings(env)).toEqual({ filter: 'family', minAgeDays: 30 })
    }
    expect(settings({ WEB_SEARCH_DOMAIN_FILTER: 'off', WEB_SEARCH_MIN_DOMAIN_AGE_DAYS: '0' })).toEqual({
      filter: 'off',
      minAgeDays: 0,
    })
  })
})

test('asks for the longest name that can be a registered domain first', () => {
  expect(registrable('www.example.com')).toEqual(['example.com'])
  expect(registrable('example.co.uk')).toEqual(['example.co.uk', 'co.uk'])
  expect(registrable('a.b.news.example.co.uk')).toEqual(['example.co.uk', 'co.uk'])
})

describe('a site', () => {
  test('passes with an address from the family filter and an old registration', async () => {
    const fetchFn = fake()
    expect(await verdict(checker(fetchFn), 'www.example.com')).toBe('passed')
    expect(asked(fetchFn)).toEqual([
      'https://family.cloudflare-dns.com/dns-query?name=www.example.com&type=A',
      BOOTSTRAP_URL,
      'https://rdap.test/com/domain/example.com',
    ])
  })

  test.each([
    ['0.0.0.0', () => address('0.0.0.0')],
    ['a filtering error code', () => address('192.0.2.1', ['EDE(17): Filtered'])],
  ])('is blocked on %s, and no registry is asked', async (_, dns) => {
    const fetchFn = fake({ dns })
    expect(await verdict(checker(fetchFn), 'bad.example.com')).toBe('blocked')
    expect(asked(fetchFn)).toHaveLength(1)
  })

  test('uses the malware-only filter when set', async () => {
    const fetchFn = fake()
    await verdict(checker(fetchFn, { WEB_SEARCH_DOMAIN_FILTER: 'security' }), 'example.com')
    expect(asked(fetchFn)[0]).toMatch(/^https:\/\/security\.cloudflare-dns\.com\//)
  })

  test.each([
    ['the name does not exist', () => json({ Status: 3 })],
    ['there is no address', () => json({ Status: 0 })],
    ['the resolver refuses', () => json({}, 429)],
    ['the answer is not JSON', () => new Response('<html>')],
    [
      'the request fails',
      (): Response => {
        throw new Error('very-private example.com')
      },
    ],
  ])('is unchecked when %s', async (_, dns) => {
    expect(await verdict(checker(fake({ dns })), 'example.com')).toBe('unchecked')
  })

  test.each([
    ['the registry limits us', () => json({}, 429)],
    ['the registry has no date', () => json({ events: [] })],
    ['the registry does not know it', () => json({}, 404)],
  ])('is unchecked, not passed, when %s', async (_, rdap) => {
    expect(await verdict(checker(fake({ rdap })), 'example.com')).toBe('unchecked')
  })

  test('is unchecked when its top-level domain has no registry listed', async () => {
    const fetchFn = fake()
    expect(await verdict(checker(fetchFn), 'example.de')).toBe('unchecked')
    expect(asked(fetchFn)).toHaveLength(2)
  })

  test('is blocked when registered under the minimum age ago', async () => {
    const rdap = () => registered('2026-12-20T00:00:00Z')
    expect(await verdict(checker(fake({ rdap })), 'example.com')).toBe('blocked')
    expect(await verdict(checker(fake({ rdap }), { WEB_SEARCH_MIN_DOMAIN_AGE_DAYS: '10' }), 'example.com')).toBe(
      'passed',
    )
  })

  test.each([404, 400])('takes the age of the registered name, not of its suffix, after a %i', async (status) => {
    const fetchFn = fake({ rdap: (name) => (name === 'example.co.uk' ? registered(OLD) : json({}, status)) })
    expect(await verdict(checker(fetchFn), 'news.example.co.uk')).toBe('passed')
    const young = fake({ rdap: (name) => registered(name === 'co.uk' ? OLD : '2026-12-29T00:00:00Z') })
    expect(await verdict(checker(young), 'example.co.uk')).toBe('blocked')
    expect(asked(young).at(-1)).toBe('https://rdap.test/uk/domain/example.co.uk')
  })

  test('asks no registry with a minimum age of 0', async () => {
    const fetchFn = fake()
    expect(await verdict(checker(fetchFn, { WEB_SEARCH_MIN_DOMAIN_AGE_DAYS: '0' }), 'example.de')).toBe('passed')
    expect(asked(fetchFn)).toHaveLength(1)
  })

  test('never passes with the filter off, though a young one is still blocked', async () => {
    const env = { WEB_SEARCH_DOMAIN_FILTER: 'off' }
    const fetchFn = fake()
    expect(await verdict(checker(fetchFn, env), 'example.com')).toBe('unchecked')
    expect(asked(fetchFn).some((url) => url.includes('dns-query'))).toBe(false)
    const rdap = () => registered('2026-12-29T00:00:00Z')
    expect(await verdict(checker(fake({ rdap }), env), 'example.com')).toBe('blocked')
  })

  test('that is an IP address or a single label is not looked up', async () => {
    const fetchFn = fake()
    const found = await checker(fetchFn)(['192.0.2.1', '[2001:db8::1]', 'localhost'])
    expect([...found.values()]).toEqual(['unchecked', 'unchecked', 'unchecked'])
    expect(fetchFn).not.toHaveBeenCalled()
  })
})

test('looks a name up once, keeps the verdict a short time, and never keeps unchecked', async () => {
  let time = NOW
  const fetchFn = fake()
  const check = checker(fetchFn, {}, () => time)
  await check(['example.com', 'example.com'])
  await check(['example.com'])
  expect(asked(fetchFn)).toHaveLength(3)
  time += CACHE_MS + 1
  await check(['example.com'])
  // The registry list is kept for longer.
  expect(asked(fetchFn)).toHaveLength(5)

  const failing = fake({ dns: () => json({}, 500) })
  const again = checker(failing)
  await again(['example.com'])
  await again(['example.com'])
  expect(asked(failing).filter((url) => url.includes('dns-query'))).toHaveLength(2)
})

test('gives up on a slow registry', async () => {
  expect(AGE_TIMEOUT_MS).toBeLessThanOrEqual(3_000)
  const fetchFn = fake({
    rdap: () => {
      throw new DOMException('timed out', 'TimeoutError')
    },
  })
  expect(await verdict(checker(fetchFn), 'example.com')).toBe('unchecked')
  for (const [, init] of fetchFn.mock.calls as unknown as [string, RequestInit][]) {
    expect(init.signal).toBeInstanceOf(AbortSignal)
  }
})
