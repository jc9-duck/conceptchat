/** GET /projects, PUT and DELETE /projects/{id} (#284). */
import type { APIGatewayProxyEvent } from 'aws-lambda'
import { isUuid } from '../conversations/format'
import { respond } from '../http'
import { limit } from '../memory/handle'
import { Refused } from '../session'
import { readProject } from './request'
import { add, edit, list, remove, type ProjectStore } from './store'

/** The request is checked before AWS is asked for anything, so `open` comes after. */
export async function handleProjects(
  event: APIGatewayProxyEvent,
  env: Record<string, string | undefined>,
  open: () => Promise<Omit<ProjectStore, 'signingKey' | 'maxProjects' | 'maxChars'>>,
) {
  const signingKey = env.MEMORY_SIGNING_KEY
  if (!signingKey) throw new Refused(503, 'unavailable')
  const maxProjects = limit(env.MAX_PROJECTS)
  const maxChars = limit(env.INSTRUCTION_MAX_CHARS)
  const store = async () => ({ ...(await open()), signingKey, maxProjects, maxChars })

  const method = event.httpMethod
  const id = event.pathParameters?.id
  if (id === undefined) {
    if (method !== 'GET') throw new Refused(400, 'invalid_request')
    return respond(event, 200, {
      projects: await list(await store()),
      limits: { maxProjects, maxInstructionChars: maxChars },
    })
  }

  if (method === 'DELETE') {
    // Wider than an ID made here, so that a record from elsewhere can be deleted.
    if (!/^[\w.-]{1,128}$/.test(id)) throw new Refused(400, 'invalid_request')
    await remove(await store(), id)
    return respond(event, 200, { id, deleted: true })
  }
  if (method !== 'PUT' || !isUuid(id)) throw new Refused(400, 'invalid_request')
  const request = readProject(event.body, event.isBase64Encoded, maxChars)
  if (!request) throw new Refused(400, 'invalid_request')
  const { updatedAt, ...fields } = request
  return respond(
    event,
    200,
    updatedAt === undefined ? await add(await store(), id, fields) : await edit(await store(), id, fields, updatedAt),
  )
}
