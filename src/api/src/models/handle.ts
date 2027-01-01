import type { DynamoDBClient } from '@aws-sdk/client-dynamodb'
import type { APIGatewayProxyEvent } from 'aws-lambda'
import { auditMode } from '../audit/record'
import { budgetsFrom, readBudget } from '../budget/budget'
import { readIdentity } from '../claims'
import { respond } from '../http'
import { LAMBDA_SERVERS } from '../tools/servers'
import { defaultOf } from './default'
import { addedModels, outputTokens, readStatus } from './status'

export interface Deps {
  dynamo: Pick<DynamoDBClient, 'send'>
  env: Record<string, string | undefined>
  now(): Date
}

/**
 * What the caller has left to spend (#228), or nothing for an exempt user or one
 * whose budget cannot be read. Chat refuses the latter; this is only the screen.
 */
async function budgetLeft(sub: string, deps: Deps) {
  try {
    const budget = await readBudget(deps.dynamo, budgetsFrom(deps.env), sub)
    if (budget.exempt) return undefined
    return { leftUsd: Math.max(0, budget.leftMicroUsd) / 1_000_000, ofUsd: budget.grantedMicroUsd / 1_000_000 }
  } catch {
    console.warn('models_budget: unavailable')
    return undefined
  }
}

/** The models to offer, which one starts selected, when they were last checked, and the caller's budget. */
export async function handleModels(event: APIGatewayProxyEvent, deps: Deps) {
  const identity = readIdentity(event.requestContext.authorizer?.claims, deps.env.CLIENT_ID)
  if (!identity) {
    console.warn('deny: claims_rejected')
    return respond(event, 401, { message: 'Unauthorized' })
  }
  try {
    const table = deps.env.STATUS_TABLE
    if (!table) throw new Error('not configured')
    const status = await readStatus(deps.dynamo, table)
    const added = addedModels(status, outputTokens(deps.env.MAX_OUTPUT_TOKENS))
    const budget = await budgetLeft(identity.sub, deps)
    return respond(event, 200, {
      checkedAt: status?.checkedAt ?? null,
      default: defaultOf(added, status?.released) ?? null,
      added,
      released: status?.released ?? {},
      ...(budget && { budget }),
      // What is recorded of a chat (#254), for the app's wording.
      usageRecords: auditMode(deps.env.AUDIT_MODE),
      // Web search (#242) is not in toolServers: a web app without its notice must not offer it.
      ...(deps.env.WEB_SEARCH_ENABLED === 'true' && { webSearch: true }),
      // Saved conversations are named by a model (#56).
      ...(deps.env.TITLES_ENABLED === 'true' && { titles: true }),
      // Which servers a user may turn on. Names only, never addresses.
      ...(deps.env.TOOLS_ENABLED === 'true' && { toolServers: LAMBDA_SERVERS.map(({ id, name }) => ({ id, name })) }),
    })
  } catch {
    // The app then says the list could not be loaded.
    console.error('models_failed')
    return respond(event, 503, { code: 'unavailable' })
  }
}
