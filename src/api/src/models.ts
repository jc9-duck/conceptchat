import { DynamoDBClient } from '@aws-sdk/client-dynamodb'
import type { APIGatewayProxyEvent } from 'aws-lambda'
import { handleModels } from './models/handle'

const dynamo = new DynamoDBClient({ maxAttempts: 2 })

export const handler = (event: APIGatewayProxyEvent) =>
  handleModels(event, { dynamo, env: process.env, now: () => new Date() })
