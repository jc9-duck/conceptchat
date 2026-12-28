/** config/tools.json: the MCP servers and the only tools that may be called (#150). */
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
}

export type Server = { id: string; name: string; endpoint: string; tools: Tool[] }

export const SERVERS: readonly Server[] = file.servers as unknown as Server[]

export const DEFAULT_TIMEOUT_SECONDS = 20

/** The Gateway's name for a server's tool. */
export const gatewayName = (serverId: string, tool: string) => `${serverId}___${tool}`
