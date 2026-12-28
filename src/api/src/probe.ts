/**
 * The owner's check that every catalog model answers in this account. It makes
 * one or two small, billed Bedrock calls per model and effort level, outside the app's
 * usage cap. Run from src/api: `npm run probe`. Exits 1 if any call fails.
 */
import { BedrockRuntimeClient } from '@aws-sdk/client-bedrock-runtime'
import { probeAll } from './chat/probe'

// The same output limit and time budget as the deployed function (infra/dev).
const maxTokens = Number(process.env.MAX_OUTPUT_TOKENS ?? 4096)
const TIMEOUT_MS = 175_000

async function main() {
  const client = new BedrockRuntimeClient({ region: process.env.AWS_REGION ?? 'us-east-1', maxAttempts: 2 })
  console.log(`Output limit ${maxTokens} tokens.`)
  const results = await probeAll(client, maxTokens, TIMEOUT_MS, (result) => {
    const { choice, ok, failure, stopReason, reasoned, text, detail } = result
    const what = `${choice.modelId}  effort=${choice.effort ?? '-'}`
    const reasoning = `reasoning=${reasoned ? 'yes' : 'no'}`
    if (ok) return console.log(`PASS  ${what}  ${reasoning}  stop=${stopReason}  ${JSON.stringify(text.slice(0, 60))}`)
    console.log(`FAIL  ${what}  ${reasoning}  ${failure}${stopReason ? `  stop=${stopReason}` : ''}`)
    if (detail) console.log(`      ${detail}`)
  })
  const failed = results.filter((result) => !result.ok).length
  console.log(`${results.length - failed} passed, ${failed} failed.`)
  if (failed) process.exitCode = 1
}

void main()
