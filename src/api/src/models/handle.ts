import type { DynamoDBClient } from '@aws-sdk/client-dynamodb'
import type { APIGatewayProxyEvent } from 'aws-lambda'
import { readIdentity } from '../claims'
import { respond } from '../http'
import { addedModels, hiddenChoices, readStatus } from './status'

export interface Deps {
  dynamo: Pick<DynamoDBClient, 'send'>
  env: Record<string, string | undefined>
  now(): Date
}

/** When the models were last checked, which catalog levels to leave out, and what to add. */
export async function handleModels(event: APIGatewayProxyEvent, deps: Deps) {
  if (!readIdentity(event.requestContext.authorizer?.claims, deps.env.CLIENT_ID)) {
    console.warn('deny: claims_rejected')
    return respond(event, 401, { message: 'Unauthorized' })
  }
  try {
    const table = deps.env.STATUS_TABLE
    if (!table) throw new Error('not configured')
    const status = await readStatus(deps.dynamo, table)
    const now = deps.now()
    return respond(event, 200, {
      checkedAt: status?.checkedAt ?? null,
      hidden: hiddenChoices(status, now),
      added: addedModels(status, now),
      released: status?.released ?? {},
    })
  } catch {
    // The app then offers the whole catalog.
    console.error('models_failed')
    return respond(event, 503, { code: 'unavailable' })
  }
}
