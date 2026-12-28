/**
 * Run by EventBridge Scheduler once a day and by infra/deploy.sh (#154). It
 * takes nothing from the event: what is checked comes from the catalog.
 */
import { BedrockRuntimeClient } from '@aws-sdk/client-bedrock-runtime'
import { DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { checkModels } from './models/check'

// The same attempts as chat.
const bedrock = new BedrockRuntimeClient({ maxAttempts: 2 })
const dynamo = new DynamoDBClient({ maxAttempts: 2 })

export const handler = () => checkModels({ bedrock, dynamo, env: process.env, now: () => new Date() })
