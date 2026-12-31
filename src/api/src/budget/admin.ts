/**
 * The owner's commands on the budgets (#228): list, set, add, remove, exempt.
 * They run with the owner's own AWS credentials, never in the app.
 */
import { GetItemCommand, ScanCommand, UpdateItemCommand, type AttributeValue, type DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { budgetOf, type Budget } from './budget'

type Client = Pick<DynamoDBClient, 'send'>

export type Change =
  | { command: 'set' | 'add'; microUsd: number }
  | { command: 'remove' | 'exempt' }

/**
 * `set`: the whole budget becomes this amount, with what was spent still spent.
 * `add`: tops up a budget that exists. Both end an exemption. `remove`: nothing is left. The item
 * stays, so that the user is not given the default again. `exempt`: no limit.
 */
export async function changeBudget(client: Client, table: string, sub: string, change: Change): Promise<Budget> {
  const { Item } = await client.send(
    new GetItemCommand({ TableName: table, Key: { sub: { S: sub } }, ConsistentRead: true }),
  )
  // Adding to nothing would quietly take the place of the default.
  if (!Item && change.command === 'add') throw new Error('this user has no budget yet: use set, with the whole amount')
  // With no item yet, there is nothing granted or spent.
  const before = Item ? budgetOf(Item) : { grantedMicroUsd: 0, leftMicroUsd: 0, exempt: false }
  const spent = before.grantedMicroUsd - before.leftMicroUsd
  const granted =
    change.command === 'set' ? change.microUsd
    : change.command === 'add' ? (before.exempt ? spent : before.grantedMicroUsd) + change.microUsd
    : change.command === 'remove' ? spent
    : before.grantedMicroUsd
  // Added, not written over, so that a chat running now is not lost.
  const more = granted - before.grantedMicroUsd
  const leftMore = change.command === 'remove' ? -before.leftMicroUsd : more

  const { Attributes } = await client.send(
    new UpdateItemCommand({
      TableName: table,
      Key: { sub: { S: sub } },
      UpdateExpression: 'SET #exempt = :exempt ADD #granted :granted, #left :left',
      // Refused if someone else changed the budget since it was read.
      ConditionExpression: 'attribute_not_exists(#granted) OR #granted = :seen',
      ExpressionAttributeNames: { '#exempt': 'exempt', '#granted': 'grantedMicroUsd', '#left': 'leftMicroUsd' },
      ExpressionAttributeValues: {
        ':exempt': { BOOL: change.command === 'exempt' },
        ':granted': { N: String(more) },
        ':left': { N: String(leftMore) },
        ':seen': { N: String(before.grantedMicroUsd) },
      },
      ReturnValues: 'ALL_NEW',
    }),
  )
  return budgetOf(Attributes!)
}

/** Every user's budget, over as many pages as it takes. */
export async function listBudgets(client: Client, table: string): Promise<(Budget & { sub: string })[]> {
  const found: (Budget & { sub: string })[] = []
  let from: Record<string, AttributeValue> | undefined
  do {
    const page = await client.send(new ScanCommand({ TableName: table, ExclusiveStartKey: from }))
    for (const item of page.Items ?? []) found.push({ sub: item.sub!.S!, ...budgetOf(item) })
    from = page.LastEvaluatedKey
  } while (from)
  return found
}

const usd = (micro: number) => `USD ${(micro / 1_000_000).toFixed(2)}`

export function formatBudget(sub: string, { grantedMicroUsd, leftMicroUsd, exempt }: Budget): string {
  const spent = usd(grantedMicroUsd - leftMicroUsd)
  if (exempt) return `user ${sub}: exempt, ${spent} spent`
  return `user ${sub}: ${usd(Math.max(0, leftMicroUsd))} left of ${usd(grantedMicroUsd)}, ${spent} spent`
}

const SUB = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/

/** The command line, checked. A mistyped ID or amount changes nothing. */
export function readCommand(args: string[]): { command: 'list' } | (Change & { sub: string }) {
  const [command, sub, value, ...rest] = args
  if (command === 'list' && sub === undefined) return { command }
  if (!sub || !SUB.test(sub) || rest.length) throw new Error(USAGE)
  if ((command === 'remove' || command === 'exempt') && value === undefined) return { command, sub }
  if ((command === 'set' || command === 'add') && /^\d{1,4}(\.\d{1,2})?$/.test(value ?? '')) {
    return { command, sub, microUsd: Math.round(Number(value) * 1_000_000) }
  }
  throw new Error(USAGE)
}

export const USAGE = 'give the table name, then: list | set <sub> <usd> | add <sub> <usd> | remove <sub> | exempt <sub>'
