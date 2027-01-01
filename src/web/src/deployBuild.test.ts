import { resolveConfig } from 'vite'
import { afterEach, expect, test, vi } from 'vitest'

afterEach(() => vi.unstubAllEnvs())

const envDir = async () => (await resolveConfig({ configFile: 'vite.config.ts' }, 'build', 'production')).envDir

test('a deploy build reads no .env files', async () => {
  vi.stubEnv('CONCEPTCHAT_DEPLOY_BUILD', '1')
  expect(await envDir()).toBe(false)
})

test('other builds still read them', async () => {
  vi.stubEnv('CONCEPTCHAT_DEPLOY_BUILD', '')
  expect(await envDir()).toEqual(expect.any(String))
})
