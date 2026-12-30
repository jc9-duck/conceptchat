import type { DynamoDBClient } from '@aws-sdk/client-dynamodb'
import type { APIGatewayProxyEvent } from 'aws-lambda'
import { auditMode } from '../audit/record'
import { readIdentity } from '../claims'
import { respond } from '../http'
import { LAMBDA_SERVERS } from '../tools/servers'
import { defaultOf } from './default'
import { addedModels, readStatus } from './status'

export interface Deps {
  dynamo: Pick<DynamoDBClient, 'send'>
  env: Record<string, string | undefined>
  now(): Date
}

/** The models to offer, which one starts selected, and when they were last checked. */
export async function handleModels(event: APIGatewayProxyEvent, deps: Deps) {
  if (!readIdentity(event.requestContext.authorizer?.claims, deps.env.CLIENT_ID)) {
    console.warn('deny: claims_rejected')
    return respond(event, 401, { message: 'Unauthorized' })
  }
  try {
    const table = deps.env.STATUS_TABLE
    if (!table) throw new Error('not configured')
    const status = await readStatus(deps.dynamo, table)
    const added = addedModels(status)
    return respond(event, 200, {
      checkedAt: status?.checkedAt ?? null,
      default: defaultOf(added, status?.released) ?? null,
      added,
      released: status?.released ?? {},
      // What is recorded of a chat (#254), for the app's wording.
      usageRecords: auditMode(deps.env.AUDIT_MODE),
      // Web search (#242) is not in toolServers: a web app without its notice must not offer it.
      ...(deps.env.WEB_SEARCH_ENABLED === 'true' && { webSearch: true }),
      // Which servers a user may turn on. Names only, never addresses.
      ...(deps.env.TOOLS_ENABLED === 'true' && { toolServers: LAMBDA_SERVERS.map(({ id, name }) => ({ id, name })) }),
    })
  } catch {
    // The app then says the list could not be loaded.
    console.error('models_failed')
    return respond(event, 503, { code: 'unavailable' })
  }
}
