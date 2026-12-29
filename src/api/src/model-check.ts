/**
 * Run by EventBridge Scheduler once a day and by infra/deploy.sh (#154, #162).
 * It takes nothing from the event: what is checked comes from config/models.json and
 * from what Bedrock lists.
 */
import { BedrockClient } from '@aws-sdk/client-bedrock'
import { BedrockRuntimeClient } from '@aws-sdk/client-bedrock-runtime'
import { DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { checkModels } from './models/check'

// The same attempts as chat.
const bedrock = new BedrockRuntimeClient({ maxAttempts: 2 })
const models = new BedrockClient({ maxAttempts: 2 })
const dynamo = new DynamoDBClient({ maxAttempts: 2 })

export const handler = (_event: unknown, context: { getRemainingTimeInMillis(): number }) =>
  checkModels({
    bedrock,
    models,
    fetch,
    dynamo,
    env: process.env,
    now: () => new Date(),
    remainingMs: () => context.getRemainingTimeInMillis(),
  })
