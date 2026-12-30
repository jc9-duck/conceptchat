/**
 * Usage audit (#254): who used what, when, and what it cost. Never content: no
 * prompt, reply, title, tool name or argument, search query, or memory text
 * comes into this file. What is kept is listed in docs/data-kept.md.
 *
 * A record is written before the model is called, at the most the request could
 * cost, and lowered to the real cost when Bedrock reports its token counts. So
 * a reply that is stopped, fails, or takes the function down with it is still
 * there, and never looks free.
 */
import type { DynamoDBClient, TransactWriteItem } from '@aws-sdk/client-dynamodb'
import { transact } from '../chat/usage'
import type { Price } from '../models/discovery'

/** The deployment's setting. A user cannot choose it. */
export type AuditMode = 'metadata' | 'strict'

/** Only the exact word turns records off. */
export const auditMode = (value: string | undefined): AuditMode => (value === 'strict' ? 'strict' : 'metadata')

export const DEFAULT_RETENTION_DAYS = 90

/** AWS's Web Search price, USD 7 per 1,000, counted even while the free allowance lasts (docs/cost.md). */
export const SEARCH_MICRO_USD = 7_000

/**
 * Whole millionths of a US dollar, rounded up, so a cost is never nothing. A
 * price per million tokens is the same number in millionths per token.
 */
export function costMicroUsd(price: Price, inputTokens: number, outputTokens: number, searches: number): number {
  const exact = inputTokens * price.inputUsdPerMillion + outputTokens * price.outputUsdPerMillion
  // Rounded first, so that 7.000000000000001 is 7.
  return Math.ceil(Number(exact.toFixed(6))) + searches * SEARCH_MICRO_USD
}

export interface Request {
  sub: string
  /** Made by the server, and signed into a reply that is continued. */
  replyId: string
  /** False for a request that continues a reply. */
  isNew: boolean
  /** From the browser, to group records. Never used for permissions or limits. */
  session?: string
  /** Whether Zero Data Retention was on, as the browser says. */
  zdr?: boolean
  model: string
  price: Price
  /** The most input tokens this request can be: its size in bytes. */
  maxInputTokens: number
  maxOutputTokens: number
  /** Searches the user approved in this request. */
  searches: number
}

export interface Outcome {
  /** Missing if Bedrock reported no counts. */
  usage?: { inputTokens: number; outputTokens: number }
  /** Searches actually sent. */
  searches: number
  /** Whether a tool other than search was called. */
  tool: boolean
}

export interface Table {
  name: string
  retentionDays: number
}

type Client = Pick<DynamoDBClient, 'send'>

/** The user's running total, which does not expire (#228). */
export const TOTAL_ID = 'total'
export const replyItemId = (replyId: string) => `reply#${replyId}`

interface Change {
  /** Attribute = value, always set. */
  set?: Record<string, { S: string } | { N: string } | { BOOL: boolean }>
  /** Attribute = value, set only if it has none. */
  first?: Record<string, { S: string } | { N: string } | { BOOL: boolean }>
  add: Record<string, number>
}

/** One update, with every name and value passed indirectly. */
function update(table: string, sub: string, id: string, { set = {}, first = {}, add }: Change): TransactWriteItem {
  const names: Record<string, string> = {}
  const values: Record<string, { S: string } | { N: string } | { BOOL: boolean }> = {}
  const named = (key: string, value: { S: string } | { N: string } | { BOOL: boolean }) => {
    names[`#${key}`] = key
    values[`:${key}`] = value
  }
  const sets = [
    ...Object.entries(set).map(([key, value]) => (named(key, value), `#${key} = :${key}`)),
    ...Object.entries(first).map(([key, value]) => (named(key, value), `#${key} = if_not_exists(#${key}, :${key})`)),
  ]
  const adds = Object.entries(add).map(([key, value]) => (named(key, { N: String(value) }), `#${key} :${key}`))
  const expression = [sets.length && `SET ${sets.join(', ')}`, adds.length && `ADD ${adds.join(', ')}`]
  return {
    Update: {
      TableName: table,
      Key: { sub: { S: sub }, id: { S: id } },
      UpdateExpression: expression.filter(Boolean).join(' '),
      ExpressionAttributeNames: names,
      ExpressionAttributeValues: values,
    },
  }
}

/**
 * Writes the record for a request that is about to call a model, and adds it to
 * the user's total. Throws if it cannot: the caller must then call nothing.
 * Returns what corrects it once the request is over.
 */
export async function startRecord(client: Client, table: Table, request: Request, now: Date) {
  const { sub, replyId, isNew, session, zdr, model, price, maxInputTokens, maxOutputTokens, searches } = request
  const most = costMicroUsd(price, maxInputTokens, maxOutputTokens, searches)
  const id = replyItemId(replyId)

  await transact(client, [
    update(table.name, sub, id, {
      set: { model: { S: model }, ...(zdr !== undefined && { zdr: { BOOL: zdr } }) },
      first: {
        at: { S: now.toISOString() },
        expiresAt: { N: String(Math.floor(now.getTime() / 1000) + table.retentionDays * 86_400) },
        tool: { BOOL: false },
        search: { BOOL: false },
        ...(session !== undefined && { sessionId: { S: session } }),
      },
      // unknownRequests: those whose cost is still the most it could be.
      add: { costMicroUsd: most, inputTokens: 0, outputTokens: 0, unknownRequests: 1 },
    }),
    update(table.name, sub, TOTAL_ID, {
      add: { costMicroUsd: most, inputTokens: 0, outputTokens: 0, unknownRequests: 1, replies: isNew ? 1 : 0 },
    }),
  ])

  return async ({ usage, searches: sent, tool }: Outcome): Promise<void> => {
    const cost = costMicroUsd(
      price,
      usage?.inputTokens ?? maxInputTokens,
      usage?.outputTokens ?? maxOutputTokens,
      sent,
    )
    const add = {
      costMicroUsd: cost - most,
      inputTokens: usage?.inputTokens ?? 0,
      outputTokens: usage?.outputTokens ?? 0,
      unknownRequests: usage ? -1 : 0,
    }
    const set = { ...(tool && { tool: { BOOL: true } }), ...(sent > 0 && { search: { BOOL: true } }) }
    // Nothing to correct: the record already says the most.
    if (!usage && add.costMicroUsd === 0 && !tool && sent === 0) return
    // Both move together, so a total never disagrees with its records.
    await transact(client, [
      update(table.name, sub, id, { set, add }),
      update(table.name, sub, TOTAL_ID, { add }),
    ])
  }
}
