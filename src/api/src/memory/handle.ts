/** GET and DELETE /memories, PUT and DELETE /memories/{id} (#165). */
import type { APIGatewayProxyEvent } from 'aws-lambda'
import { isUuid } from '../conversations/format'
import { respond } from '../http'
import { Refused } from '../session'
import { readMemory } from './request'
import { add, edit, list, remove, removeAll, type MemoryStore } from './store'

export const limit = (value: string | undefined) => {
  const parsed = Number(value)
  // Unset or unreadable allows nothing.
  return Number.isInteger(parsed) && parsed > 0 ? parsed : 0
}

/** The request is checked before AWS is asked for anything, so `open` comes after. */
export async function handleMemories(
  event: APIGatewayProxyEvent,
  env: Record<string, string | undefined>,
  open: () => Promise<Omit<MemoryStore, 'signingKey' | 'maxMemories' | 'maxChars'>>,
) {
  const signingKey = env.MEMORY_SIGNING_KEY
  if (!signingKey) throw new Refused(503, 'unavailable')
  const maxMemories = limit(env.MAX_MEMORIES)
  const maxChars = limit(env.MAX_MEMORY_CHARS)
  const store = async () => ({ ...(await open()), signingKey, maxMemories, maxChars })

  const method = event.httpMethod
  const id = event.pathParameters?.id
  if (id === undefined) {
    if (method === 'GET') {
      return respond(event, 200, { memories: await list(await store()), limits: { maxMemories, maxChars } })
    }
    if (method !== 'DELETE') throw new Refused(400, 'invalid_request')
    await removeAll(await store())
    return respond(event, 200, { deleted: true })
  }

  if (method === 'DELETE') {
    // Wider than an ID made here, so that a record from elsewhere can be deleted.
    if (!/^[\w.-]{1,128}$/.test(id)) throw new Refused(400, 'invalid_request')
    await remove(await store(), id)
    return respond(event, 200, { id, deleted: true })
  }
  if (method !== 'PUT' || !isUuid(id)) throw new Refused(400, 'invalid_request')
  const request = readMemory(event.body, event.isBase64Encoded, maxChars)
  if (!request) throw new Refused(400, 'invalid_request')
  const { text, updatedAt } = request
  return respond(event, 200, updatedAt === undefined ? await add(await store(), id, text) : await edit(await store(), id, text, updatedAt))
}
