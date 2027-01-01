import { DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { KMSClient } from '@aws-sdk/client-kms'
import { S3Client } from '@aws-sdk/client-s3'
import type { STSClient } from '@aws-sdk/client-sts'
import type { APIGatewayProxyEvent } from 'aws-lambda'
import { readIdentity } from '../claims'
import { respond } from '../http'
import { handleInstructions } from '../instructions/handle'
import { handleMemories } from '../memory/handle'
import { handleProjects } from '../projects/handle'
import { idTokenOf, keyFor, subjectOf, userCredentials, type Credentials } from '../session'
import { isConversationId, readArchive, readMove, readRename, readSave, type Limits } from './limits'
import { archive, list, move, read, Refused, remove, rename, save, type Store } from './store'

export type Clients = Pick<Store, 's3' | 'dynamo' | 'kms'>

export interface Deps {
  sts: Pick<STSClient, 'send'>
  clients: (credentials: Credentials) => Clients
  env: Record<string, string | undefined>
  now: () => Date
}

export const awsClients = (credentials: Credentials): Clients => ({
  s3: new S3Client({ credentials }),
  dynamo: new DynamoDBClient({ credentials, maxAttempts: 2 }),
  kms: new KMSClient({ credentials, maxAttempts: 2 }),
})

const number = (value: string | undefined) => {
  const parsed = Number(value)
  // Unset or unreadable allows nothing.
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0
}

export async function handleConversations(event: APIGatewayProxyEvent, deps: Deps) {
  const { env } = deps
  try {
    const identity = readIdentity(event.requestContext.authorizer?.claims, env.CLIENT_ID)
    if (!identity) throw new Refused(401, 'unauthorized')

    const idToken = idTokenOf(event.headers)
    const keyArn = keyFor(env, identity.sub, idToken)
    if (!keyArn) throw new Refused(403, 'saving_unavailable')

    if (!idToken || subjectOf(idToken) !== identity.sub) throw new Refused(401, 'unauthorized')

    const limits: Limits = {
      maxConversations: number(env.MAX_CONVERSATIONS),
      maxMessages: number(env.MAX_MESSAGES),
      maxBytes: number(env.MAX_BYTES),
      maxVersions: number(env.MAX_VERSIONS),
    }

    const session = async () =>
      deps.clients(
        await userCredentials(deps.sts, { roleArn: env.DATA_ROLE_ARN, sessionName: 'openchat-conversations', idToken }),
      )

    const records = async () => ({
      ...(await session()),
      table: env.TABLE!,
      keyArn,
      sub: identity.sub,
      now: deps.now,
    })
    if (event.resource?.startsWith('/memories')) return await handleMemories(event, env, records)
    if (event.resource?.startsWith('/projects')) return await handleProjects(event, env, records)

    if (event.resource === '/instructions') {
      return await handleInstructions(event, env, async () => ({
        ...(await session()),
        table: env.TABLE!,
        keyArn,
        sub: identity.sub,
        now: deps.now,
      }))
    }

    // Check the request before asking AWS for anything.
    const method = event.httpMethod
    const id = event.pathParameters?.id
    let request
    let moveTo
    let renameTo
    let archiveTo
    if (id === undefined) {
      if (method !== 'GET') throw new Refused(400, 'invalid_request')
    } else {
      if (!isConversationId(id)) throw new Refused(400, 'invalid_request')
      if (method === 'PUT') {
        moveTo = readMove(event.body, event.isBase64Encoded)
        renameTo = moveTo ? undefined : readRename(event.body, event.isBase64Encoded)
        archiveTo = moveTo || renameTo ? undefined : readArchive(event.body, event.isBase64Encoded)
        request = moveTo || renameTo || archiveTo ? undefined : readSave(event.body, event.isBase64Encoded, limits)
        if (!moveTo && !renameTo && !archiveTo && !request) throw new Refused(400, 'invalid_request')
      } else if (method !== 'GET' && method !== 'DELETE') {
        throw new Refused(400, 'invalid_request')
      }
    }

    const store: Store = {
      ...(await session()),
      bucket: env.BUCKET!,
      table: env.TABLE!,
      keyArn,
      sub: identity.sub,
      limits,
      now: deps.now,
    }

    if (id === undefined) return respond(event, 200, { conversations: await list(store) })
    if (moveTo) return respond(event, 200, await move(store, id, moveTo.projectId))
    if (renameTo) return respond(event, 200, await rename(store, id, renameTo.title, renameTo.generated))
    if (archiveTo) return respond(event, 200, await archive(store, id, archiveTo.archived))
    if (request) return respond(event, 200, await save(store, id, request))
    if (method === 'GET') return respond(event, 200, await read(store, id))
    await remove(store, id)
    return respond(event, 200, { id, deleted: true })
  } catch (error) {
    if (error instanceof Refused) {
      // The code only: never a message, which could quote content or a token.
      if (error.status >= 500) console.error(`conversations_failed: ${error.code}`)
      return respond(event, error.status, { code: error.code })
    }
    console.error('conversations_failed: failed')
    return respond(event, 500, { code: 'failed' })
  }
}
