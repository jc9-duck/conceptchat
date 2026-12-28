import type { BedrockRuntimeClient } from '@aws-sdk/client-bedrock-runtime'
import type { DynamoDBClient } from '@aws-sdk/client-dynamodb'
import type { APIGatewayProxyEvent } from 'aws-lambda'
import { readIdentity } from '../claims'
import { defaultOf } from '../models/default'
import { addedModels, readStatus } from '../models/status'
import { findChoice, type Choice, type Refusal } from './catalog'
import { readRequest } from './limits'
import { startReply, toFailure, type Failure } from './model'
import { reserveChat } from './usage'

export interface Reply {
  write(chunk: string): void
  end(): void
}

export interface Deps {
  bedrock: Pick<BedrockRuntimeClient, 'send'>
  dynamo: Pick<DynamoDBClient, 'send'>
  /** Starts the HTTP response. Called exactly once. */
  open(statusCode: number, headers: Record<string, string>): Reply
  env: Record<string, string | undefined>
  now(): Date
  /** Milliseconds allowed for the model. */
  budgetMs: number
}

const STATUS: Record<Failure, number> = {
  throttled: 429,
  timeout: 504,
  model_unavailable: 502,
  unavailable: 503,
  broken: 502,
  failed: 500,
}

/**
 * Only what the last check offers may be called (#171). Null if that cannot be
 * read: then nothing is called.
 */
async function offeredChoice(model: string | undefined, effort: string | undefined, deps: Deps): Promise<Choice | Refusal | null> {
  try {
    const table = deps.env.STATUS_TABLE
    if (!table) return null
    const status = await readStatus(deps.dynamo, table)
    const offered = addedModels(status)
    return findChoice(offered, model, effort, defaultOf(offered, status?.released))
  } catch {
    return null
  }
}

/**
 * One chat turn. The response is either an error status with `{"code"}`, or 200
 * with one JSON event per line: any number of `delta`, then `done` (with the
 * token counts, when Bedrock reports them) or `error`.
 * Nothing from the request, the reply, or the caller is ever logged.
 */
export async function handleChat(event: APIGatewayProxyEvent, deps: Deps): Promise<void> {
  const origin = event.stageVariables?.allowedOrigin
  const open = (statusCode: number, contentType: string) =>
    deps.open(statusCode, {
      'content-type': contentType,
      'cache-control': 'no-store',
      ...(origin ? { 'access-control-allow-origin': origin } : {}),
    })
  const refuse = (statusCode: number, code: string) => {
    const reply = open(statusCode, 'application/json')
    reply.write(JSON.stringify({ code }))
    reply.end()
  }

  let reply: Reply | undefined
  const abort = new AbortController()
  const timer = setTimeout(() => abort.abort(), deps.budgetMs)
  try {
    if (!readIdentity(event.requestContext.authorizer?.claims, deps.env.CLIENT_ID)) {
      console.warn('deny: claims_rejected')
      return refuse(401, 'unauthorized')
    }
    if (deps.env.CHAT_ENABLED !== 'true') return refuse(503, 'disabled')

    const request = readRequest(event.body, event.isBase64Encoded)
    if (!request) return refuse(400, 'invalid_request')
    // Refused before counting: nothing that is not offered costs anything.
    const choice = await offeredChoice(request.model, request.effort, deps)
    if (choice === null) {
      console.error('chat_failed: unavailable')
      return refuse(503, 'unavailable')
    }
    if (choice === 'unknown_model') return refuse(400, 'model_unavailable')
    if (choice === 'unknown_effort') return refuse(400, 'invalid_request')

    const maxTokens = Number(deps.env.MAX_OUTPUT_TOKENS)
    const table = deps.env.USAGE_TABLE
    if (!table || !(maxTokens >= 1)) throw new Error('not configured')

    // Counted before the model is called. If counting fails, nothing is called.
    const reservation = await reserveChat(
      deps.dynamo,
      { table, daily: Number(deps.env.DAILY_LIMIT), monthly: Number(deps.env.MONTHLY_LIMIT) },
      deps.now(),
    )
    if (reservation !== 'ok') {
      console.warn(`chat_refused: ${reservation}`)
      return refuse(429, reservation)
    }

    const events = await startReply(deps.bedrock, request.turns, maxTokens, abort.signal, choice)
    reply = open(200, 'application/x-ndjson')
    for await (const item of events) reply.write(`${JSON.stringify(item)}\n`)
    reply.end()
  } catch (error) {
    // An abort can surface under other names, so the signal decides.
    const code = abort.signal.aborted ? 'timeout' : toFailure(error)
    console.error(`chat_failed: ${code}`)
    if (!reply) return refuse(STATUS[code], code)
    reply.write(`${JSON.stringify({ type: 'error', code })}\n`)
    reply.end()
  } finally {
    clearTimeout(timer)
  }
}
