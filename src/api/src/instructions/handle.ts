/** GET, PUT and DELETE /instructions (#285). */
import type { APIGatewayProxyEvent } from 'aws-lambda'
import { respond } from '../http'
import { limit } from '../memory/handle'
import { Refused } from '../session'
import { readInstructions } from './request'
import { read, remove, save, type InstructionStore } from './store'

/** The request is checked before AWS is asked for anything, so `open` comes after. */
export async function handleInstructions(
  event: APIGatewayProxyEvent,
  env: Record<string, string | undefined>,
  open: () => Promise<Omit<InstructionStore, 'signingKey' | 'maxChars'>>,
) {
  // One signing key for what users save to be sent to a model, told apart by label.
  const signingKey = env.MEMORY_SIGNING_KEY
  if (!signingKey) throw new Refused(503, 'unavailable')
  const maxChars = limit(env.INSTRUCTION_MAX_CHARS)
  const store = async () => ({ ...(await open()), signingKey, maxChars })

  switch (event.httpMethod) {
    case 'GET':
      return respond(event, 200, { instructions: await read(await store()), limits: { maxChars } })
    case 'DELETE':
      await remove(await store())
      return respond(event, 200, { deleted: true })
    case 'PUT': {
      const request = readInstructions(event.body, event.isBase64Encoded, maxChars)
      if (!request) throw new Refused(400, 'invalid_request')
      const { updatedAt, ...value } = request
      return respond(event, 200, await save(await store(), value, updatedAt))
    }
    default:
      throw new Refused(400, 'invalid_request')
  }
}
