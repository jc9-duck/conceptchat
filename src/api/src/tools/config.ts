/**
 * The MCP servers and the only tools that may be called (#150): config/tools.json,
 * and the deployer's own config/tools.local.json, which Git ignores.
 */
import file from '../../../../config/tools.json'

export type Schema = {
  type: string
  description?: string
  properties?: Record<string, Schema>
  items?: Schema
  required?: string[]
  additionalProperties?: boolean
  minItems?: number
  maxItems?: number
  maxLength?: number
  pattern?: string
}

export type Tool = {
  name: string
  description: string
  inputSchema: Schema
  /** Arguments the server side adds to every call. The model never sets them. */
  fixedArguments?: Record<string, unknown>
  /** The same, added to each item of an array argument. */
  fixedItemArguments?: Record<string, Record<string, unknown>>
  timeoutSeconds?: number
  /** Arguments for npm run tools:check to call it with. Without them it is only compared. */
  sample?: Record<string, unknown>
}

export type Server = { id: string; name: string; endpoint: string; tools: Tool[] }

export const SERVERS: readonly Server[] = file.servers as unknown as Server[]

export const DEFAULT_TIMEOUT_SECONDS = 20

export const SERVER_ID = /^[0-9a-zA-Z]+(-[0-9a-zA-Z]+)*$/

/** Web search (#242) is defined in the code (web-search.ts), so no file may use its id. */
export const SEARCH_SERVER_ID = 'web-search'

/** The committed servers and the local ones. A local file cannot redefine a committed server. */
export function mergeServers(committed: readonly Server[], local: readonly Server[]): Server[] {
  const all = [...committed, ...local]
  const ids = new Set<string>()
  for (const { id, endpoint } of all) {
    if (!SERVER_ID.test(id)) throw new Error(`${id}: a server id is letters, digits and single hyphens`)
    if (id === SEARCH_SERVER_ID) throw new Error(`${id}: web search uses this id`)
    if (ids.has(id)) throw new Error(`${id}: two servers have this id`)
    if (!endpoint.startsWith('https://')) throw new Error(`${id}: the address must start with https://`)
    ids.add(id)
  }
  return all
}

/** The Gateway's name for a server's tool. */
export const gatewayName = (serverId: string, tool: string) => `${serverId}___${tool}`
