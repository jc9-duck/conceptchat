/**
 * A spending budget for each user (#228): one amount, once, that does not renew.
 * One item per user, holding only what was granted, what is left, and whether
 * the user is exempt. No content, in either audit mode.
 *
 * The most a request could cost is taken before anything is called, in one
 * conditional write, so requests made at once cannot spend the same money
 * twice. What was not used is given back afterwards. If that fails, or the
 * function dies, the higher figure stays.
 */
import { GetItemCommand, type AttributeValue, type DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { transact } from '../chat/usage'

type Client = Pick<DynamoDBClient, 'send'>

export interface Budgets {
  table: string
  /** What a user with no item yet is given, in millionths of a US dollar. */
  defaultMicroUsd: number
}

/** Throws unless both settings are there: the caller must then refuse. */
export function budgetsFrom(env: Record<string, string | undefined>): Budgets {
  const table = env.BUDGET_TABLE
  const usd = env.TESTER_BUDGET_USD?.trim() ? Number(env.TESTER_BUDGET_USD) : NaN
  if (!table || !Number.isFinite(usd) || usd < 0) throw new Error('not configured')
  return { table, defaultMicroUsd: Math.round(usd * 1_000_000) }
}

const amount = (value: number): AttributeValue => ({ N: String(value) })

/**
 * Takes `most` from the user's budget, or takes nothing and says it is used up.
 * The first request of a user creates their item. An exempt user is never
 * refused; what they spend is still counted. Throws on anything else.
 */
export async function takeFromBudget(
  client: Client,
  { table, defaultMicroUsd }: Budgets,
  sub: string,
  most: number,
): Promise<'ok' | 'budget_used'> {
  // With no item yet, the default must cover the request.
  const enough = [...(defaultMicroUsd >= most ? ['attribute_not_exists(#left)'] : []), '#left >= :most', '#exempt = :yes']
  try {
    await transact(client, [
      {
        Update: {
          TableName: table,
          Key: { sub: { S: sub } },
          UpdateExpression:
            'SET #left = if_not_exists(#left, :default) - :most, #granted = if_not_exists(#granted, :default)',
          ConditionExpression: enough.join(' OR '),
          ExpressionAttributeNames: { '#left': 'leftMicroUsd', '#granted': 'grantedMicroUsd', '#exempt': 'exempt' },
          ExpressionAttributeValues: { ':most': amount(most), ':default': amount(defaultMicroUsd), ':yes': { BOOL: true } },
        },
      },
    ])
    return 'ok'
  } catch (error) {
    const reasons = (error as { CancellationReasons?: { Code?: string }[] }).CancellationReasons
    if (reasons?.[0]?.Code === 'ConditionalCheckFailed') return 'budget_used'
    throw error
  }
}

/**
 * Gives back what a request did not use. Negative if it used more than was
 * taken. A transaction, so that the SDK's own retry cannot give it back twice.
 */
export async function giveBack(client: Client, { table }: Budgets, sub: string, microUsd: number): Promise<void> {
  if (microUsd === 0) return
  await transact(client, [
    {
      Update: {
        TableName: table,
        Key: { sub: { S: sub } },
        UpdateExpression: 'ADD #left :back',
        ExpressionAttributeNames: { '#left': 'leftMicroUsd' },
        ExpressionAttributeValues: { ':back': amount(microUsd) },
      },
    },
  ])
}

export interface Budget {
  grantedMicroUsd: number
  leftMicroUsd: number
  exempt: boolean
}

export const budgetOf = (item: Record<string, AttributeValue>): Budget => ({
  grantedMicroUsd: Number(item.grantedMicroUsd!.N),
  leftMicroUsd: Number(item.leftMicroUsd!.N),
  exempt: item.exempt?.BOOL === true,
})

/** The user's budget, or what their first chat would give them. */
export async function readBudget(client: Client, { table, defaultMicroUsd }: Budgets, sub: string): Promise<Budget> {
  const { Item } = await client.send(
    new GetItemCommand({ TableName: table, Key: { sub: { S: sub } }, ConsistentRead: true }),
  )
  return Item ? budgetOf(Item) : { grantedMicroUsd: defaultMicroUsd, leftMicroUsd: defaultMicroUsd, exempt: false }
}
