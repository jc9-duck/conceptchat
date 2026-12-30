import { TransactWriteItemsCommand, type DynamoDBClient, type TransactWriteItem } from '@aws-sdk/client-dynamodb'

/**
 * The spending cap: a count of chats per UTC day and month, shared by all users
 * and both APIs. A chat is counted before the model is called, so one that
 * fails or is stopped still counts. Only a date and a number are stored.
 */
export type Reservation = 'ok' | 'day_limit' | 'month_limit' | 'throttled'

/**
 * Every chat writes the same items, so two at once can collide. The SDK
 * does not retry a cancelled transaction, so it is done here (#215).
 */
const ATTEMPTS = 4
/** The longest first wait. It doubles each time; the actual wait is random. */
const RETRY_WAIT_MS = 50

export interface Caps {
  table: string
  daily: number
  monthly: number
}

/** Throws if the count cannot be read or written; the caller must then refuse. */
export const reserveChat = (client: Pick<DynamoDBClient, 'send'>, caps: Caps, now: Date): Promise<Reservation> =>
  reserve(client, caps, now, (today) => [`day#${today}`, `month#${today.slice(0, 7)}`])

/**
 * The caps on web search (#242): a user's searches per UTC day, and everyone's
 * per month. Counted for each search, just before it is sent, in the chat
 * count's table. The day's item holds the user's ID, and expires.
 */
export const reserveSearch = (
  client: Pick<DynamoDBClient, 'send'>,
  caps: Caps,
  sub: string,
  now: Date,
): Promise<Reservation> =>
  reserve(client, caps, now, (today) => [`search#day#${today}#${sub}`, `search#month#${today.slice(0, 7)}`])

async function reserve(
  client: Pick<DynamoDBClient, 'send'>,
  caps: Caps,
  now: Date,
  periods: (today: string) => [day: string, month: string],
): Promise<Reservation> {
  // A limit below one, or unreadable, allows nothing.
  if (!(caps.daily >= 1)) return 'day_limit'
  if (!(caps.monthly >= 1)) return 'month_limit'

  const [day, month] = periods(now.toISOString().slice(0, 10))
  const add = (period: string, limit: number, keepDays: number): TransactWriteItem => ({
    Update: {
      TableName: caps.table,
      Key: { period: { S: period } },
      // Named indirectly, so that neither can clash with a reserved word.
      UpdateExpression: 'ADD #used :one SET #expires = :expires',
      ConditionExpression: 'attribute_not_exists(#used) OR #used < :limit',
      ExpressionAttributeNames: { '#used': 'used', '#expires': 'expiresAt' },
      ExpressionAttributeValues: {
        ':one': { N: '1' },
        ':limit': { N: String(Math.floor(limit)) },
        ':expires': { N: String(Math.floor(now.getTime() / 1000) + keepDays * 86_400) },
      },
    },
  })

  try {
    // Both counts move together, or neither does.
    await transact(client, [add(day, caps.daily, 7), add(month, caps.monthly, 62)])
    return 'ok'
  } catch (error) {
    const reasons = reasonsOf(error)
    if (reasons?.[1]?.Code === 'ConditionalCheckFailed') return 'month_limit'
    if (reasons?.[0]?.Code === 'ConditionalCheckFailed') return 'day_limit'
    if (conflicted(error)) return 'throttled'
    throw error
  }
}

const reasonsOf = (error: unknown) => (error as { CancellationReasons?: { Code?: string }[] }).CancellationReasons

/** Cancelled only by another write to the same items. */
const conflicted = (error: unknown) => {
  const reasons = reasonsOf(error)
  return (
    Boolean(reasons?.some((reason) => reason.Code === 'TransactionConflict')) &&
    !reasons!.some((reason) => reason.Code === 'ConditionalCheckFailed')
  )
}

/** All of the writes or none, tried again if another write got in the way (#215). */
export async function transact(client: Pick<DynamoDBClient, 'send'>, items: TransactWriteItem[]): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await client.send(new TransactWriteItemsCommand({ TransactItems: items }))
      return
    } catch (error) {
      // A cancelled transaction wrote nothing, so trying again cannot count
      // anything twice. After any other error it might have, so nothing is retried.
      if (!conflicted(error) || attempt === ATTEMPTS) throw error
      const wait = Math.random() * RETRY_WAIT_MS * 2 ** (attempt - 1)
      await new Promise((resolve) => setTimeout(resolve, wait))
    }
  }
}
