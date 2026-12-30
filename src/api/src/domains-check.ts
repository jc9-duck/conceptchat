/**
 * `npm run domains:check [host…]` (#245): runs the chat function's site check
 * from this machine. No AWS and no credentials. The names are sent to
 * Cloudflare and to their registries. With no names, it uses harmless test
 * names and fails unless the answers are as expected.
 */
import { domainChecker, settings } from './tools/domain-check'

const EXPECTED = {
  'example.com': 'passed',
  'malware.testcategory.com': 'blocked',
  'nudity.testcategory.com': 'blocked',
}

const named = process.argv.slice(2)
const { filter, minAgeDays } = settings(process.env)
console.log(`Filter: ${filter}. Minimum domain age: ${minAgeDays} days.`)
const verdicts = await domainChecker(process.env)(named.length ? named : Object.keys(EXPECTED))
for (const [host, verdict] of verdicts) console.log(`${verdict.padEnd(9)} ${host}`)
if (!named.length && !Object.entries(EXPECTED).every(([host, verdict]) => verdicts.get(host) === verdict)) {
  console.log('Not as expected with the default settings.')
  process.exitCode = 1
}
