/**
 * The owner's view of the usage records (#254): cost per user and per session.
 * It reads what record.ts writes, which holds no content.
 */
import { ScanCommand, type AttributeValue, type DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { TOTAL_ID } from './record'

interface Sum {
  replies: number
  costMicroUsd: number
  inputTokens: number
  outputTokens: number
  /** Requests whose cost is the most it could have been. */
  unknownRequests: number
}

export interface Session extends Sum {
  session: string
  first: string
  last: string
  models: string[]
  tool: boolean
  search: boolean
}

export interface User {
  sub: string
  /** Since records began; does not expire. */
  total: Sum
  /** From the records still kept, latest first. */
  sessions: Session[]
}

const number = (value?: AttributeValue) => Number(value?.N ?? 0)

const sumOf = (item: Record<string, AttributeValue>, replies: number): Sum => ({
  replies,
  costMicroUsd: number(item.costMicroUsd),
  inputTokens: number(item.inputTokens),
  outputTokens: number(item.outputTokens),
  unknownRequests: number(item.unknownRequests),
})

/** Every item, over as many pages as it takes. */
async function scan(client: Pick<DynamoDBClient, 'send'>, table: string) {
  const items: Record<string, AttributeValue>[] = []
  let from: Record<string, AttributeValue> | undefined
  do {
    const page = await client.send(new ScanCommand({ TableName: table, ExclusiveStartKey: from }))
    items.push(...(page.Items ?? []))
    from = page.LastEvaluatedKey
  } while (from)
  return items
}

export async function readUsage(client: Pick<DynamoDBClient, 'send'>, table: string, now: Date): Promise<User[]> {
  const users = new Map<string, { total: Sum; sessions: Map<string, Session> }>()
  for (const item of await scan(client, table)) {
    const sub = item.sub!.S!
    let user = users.get(sub)
    if (!user) users.set(sub, (user = { total: sumOf({}, 0), sessions: new Map() }))
    if (item.id!.S === TOTAL_ID) {
      user.total = sumOf(item, number(item.replies))
      continue
    }
    // DynamoDB removes an expired item some time later, not at once.
    if (number(item.expiresAt) * 1000 <= now.getTime()) continue
    const id = item.sessionId?.S ?? '(none)'
    const at = item.at!.S!
    const before = user.sessions.get(id)
    const reply = sumOf(item, 1)
    user.sessions.set(id, {
      session: id,
      first: before && before.first < at ? before.first : at,
      last: before && before.last > at ? before.last : at,
      models: [...new Set([...(before?.models ?? []), item.model!.S!])],
      tool: Boolean(item.tool?.BOOL) || Boolean(before?.tool),
      search: Boolean(item.search?.BOOL) || Boolean(before?.search),
      replies: reply.replies + (before?.replies ?? 0),
      costMicroUsd: reply.costMicroUsd + (before?.costMicroUsd ?? 0),
      inputTokens: reply.inputTokens + (before?.inputTokens ?? 0),
      outputTokens: reply.outputTokens + (before?.outputTokens ?? 0),
      unknownRequests: reply.unknownRequests + (before?.unknownRequests ?? 0),
    })
  }
  return [...users]
    .map(([sub, { total, sessions }]) => ({
      sub,
      total,
      sessions: [...sessions.values()].sort((a, b) => b.last.localeCompare(a.last)),
    }))
    .sort((a, b) => b.total.costMicroUsd - a.total.costMicroUsd)
}

const usd = (micro: number) => `USD ${(micro / 1_000_000).toFixed(6)}`

const line = ({ replies, costMicroUsd, inputTokens, outputTokens, unknownRequests }: Sum) =>
  `${replies} replies, ${usd(costMicroUsd)}, ${inputTokens} input and ${outputTokens} output tokens` +
  (unknownRequests ? `, ${unknownRequests} requests counted at their maximum` : '')

export function formatUsage(users: User[]): string {
  if (!users.length) return 'No usage records.'
  return users
    .flatMap(({ sub, total, sessions }) => [
      `user ${sub}`,
      `  total: ${line(total)}`,
      ...sessions.flatMap((session) => [
        `  session ${session.session}, ${session.first} to ${session.last}`,
        `    ${line(session)}`,
        `    ${session.models.join(', ')}; tools: ${session.tool ? 'yes' : 'no'}; search: ${session.search ? 'yes' : 'no'}`,
      ]),
    ])
    .join('\n')
}
