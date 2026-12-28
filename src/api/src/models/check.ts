/**
 * One scheduled check: every catalog model and level, with chat's settings, then
 * the stored status is updated. Only model IDs, levels, and fixed codes are
 * logged: never a reply or an error message from AWS.
 */
import type { BedrockRuntimeClient } from '@aws-sdk/client-bedrock-runtime'
import type { DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { probeAll, type ProbeResult } from '../chat/probe'
import { hiddenChoices, nextStatus, readStatus, writeStatus } from './status'

export interface Deps {
  bedrock: Pick<BedrockRuntimeClient, 'send'>
  dynamo: Pick<DynamoDBClient, 'send'>
  env: Record<string, string | undefined>
  now(): Date
}

export interface Summary {
  /** 'off' while chat is turned off: no model is called. */
  check: 'done' | 'off'
  passed: number
  failed: number
  hidden: number
}

export async function checkModels(deps: Deps): Promise<Summary> {
  if (deps.env.CHAT_ENABLED !== 'true') {
    console.log('model_check: off')
    return { check: 'off', passed: 0, failed: 0, hidden: 0 }
  }
  const table = deps.env.STATUS_TABLE
  const maxTokens = Number(deps.env.MAX_OUTPUT_TOKENS)
  const timeoutMs = Number(deps.env.CALL_TIMEOUT_MS)
  if (!table || !(maxTokens >= 1) || !(timeoutMs >= 1)) throw new Error('not configured')

  // Read first: if the table cannot be read, no model is called.
  const previous = await readStatus(deps.dynamo, table)

  const results = await probeAll(deps.bedrock, maxTokens, timeoutMs, ({ choice, ok, failure }: ProbeResult) => {
    console.log(`model_check: ${choice.modelId} ${choice.effort ?? '-'} ${ok ? 'pass' : (failure ?? 'failed')}`)
  })

  const now = deps.now()
  const status = nextStatus(previous, results, now)
  await writeStatus(deps.dynamo, table, status)
  const passed = results.filter((result) => result.ok).length
  return { check: 'done', passed, failed: results.length - passed, hidden: hiddenChoices(status, now).length }
}
