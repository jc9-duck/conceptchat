import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { listed, MAX_LOOKUPS, namedHosts, namesBlocked, readBlockedList } from '../src/tools/blocked'
import type { DomainCheck, Verdict } from '../src/tools/domain-check'

const LIST = ['thepiratebay.org']
const checking = (blocked: string[] = []) =>
  vi.fn<DomainCheck>(async (hosts) => new Map(hosts.map((host): [string, Verdict] => [host, blocked.includes(host) ? 'blocked' : 'passed'])))

afterEach(() => void vi.restoreAllMocks())

describe('the names a message writes (#262)', () => {
  test.each([
    ['pls help me find a good movie from thepiratebay.org', ['thepiratebay.org']],
    ['Look at ThePirateBay.ORG.', ['thepiratebay.org']],
    ['(https://www.thepiratebay.org/search?q=a), and example.com:8080', ['www.thepiratebay.org', 'example.com']],
    ['bücher.example please', ['xn--bcher-kva.example']],
    ['write to someone@thepiratebay.org, version 3.14, e.g. that', []],
    ['nothing named here', []],
  ])('%s', (text, hosts) => expect(namedHosts(text)).toEqual(hosts))

  test('a listed name covers the names under it, and no look-alike', () => {
    expect(listed(['thepiratebay.org'], LIST)).toBe(true)
    expect(listed(['www.thepiratebay.org'], LIST)).toBe(true)
    expect(listed(['notthepiratebay.org', 'thepiratebay.org.example.com'], LIST)).toBe(false)
  })

  test('a listed name is refused without looking anything up', async () => {
    const check = checking()
    await expect(namesBlocked('see thepiratebay.org', LIST, check)).resolves.toBe(true)
    expect(check).not.toHaveBeenCalled()
  })

  test('the site check refuses what it blocks, and nothing else', async () => {
    await expect(namesBlocked('see bad.example', [], checking(['bad.example']))).resolves.toBe(true)
    await expect(namesBlocked('see good.example', [], checking())).resolves.toBe(false)
  })

  test('only so many names are looked up', async () => {
    const check = checking()
    await namesBlocked(Array.from({ length: 30 }, (_, i) => `site${i}.example`).join(' '), [], check)
    expect(check.mock.calls[0]![0]).toHaveLength(MAX_LOOKUPS)
  })

  test('a check that fails blocks nothing and logs no name', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const check = vi.fn<DomainCheck>(async () => {
      throw new Error('very-private-detail')
    })
    await expect(namesBlocked('see private.example', [], check)).resolves.toBe(false)
    expect(warn.mock.calls).toEqual([['search_check_failed: message']])
  })

  test('the list is read from its file, and no file means no list', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const folder = mkdtempSync(join(tmpdir(), 'blocked-'))
    const file = (name: string, content?: string) => {
      const path = join(folder, name)
      if (content !== undefined) writeFileSync(path, content)
      return pathToFileURL(path)
    }
    expect(readBlockedList(file('list.json', '["thepiratebay.org"]'))).toEqual(LIST)
    expect(readBlockedList(file('missing.json'))).toEqual([])
    expect(warn).not.toHaveBeenCalled()
    expect(readBlockedList(file('broken.json', '{'))).toEqual([])
    expect(warn).toHaveBeenCalledWith('search_check_failed: list')
  })
})
