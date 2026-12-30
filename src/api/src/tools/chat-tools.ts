/**
 * The tools as chat uses them (#150): what the model is told, which arguments
 * are allowed, and one call through the Gateway. Only tools in the reviewed
 * files can be reached, whatever else the Gateway offers.
 */
import type { Tool as BedrockTool } from '@aws-sdk/client-bedrock-runtime'
import { isRecord, jsonBytes, MAX_INPUT_BYTES, type Call } from '../chat/tool-steps'
import { callArguments } from './check'
import { DEFAULT_TIMEOUT_SECONDS, gatewayName, type Schema, type Server, type Tool } from './config'
import type { GatewayRequest } from './gateway'

/** Bedrock's limit on a tool's name. */
const MAX_NAME = 64

export interface Allowed {
  server: string
  tool: Tool
}

/** The allowed tools of the servers turned on, by the name the model is given. */
export function allowedTools(servers: readonly Server[], on: string[]): Map<string, Allowed> {
  const tools = new Map<string, Allowed>()
  for (const server of servers) {
    if (!on.includes(server.id)) continue
    for (const tool of server.tools) {
      const name = gatewayName(server.id, tool.name)
      if (name.length <= MAX_NAME && /^[\w-]+$/.test(name)) tools.set(name, { server: server.id, tool })
    }
  }
  return tools
}

export const toolSpecs = (tools: Map<string, Allowed>): BedrockTool[] =>
  [...tools].map(([name, { tool }]) => ({
    toolSpec: { name, description: tool.description, inputSchema: { json: tool.inputSchema as never } },
  }))

/** Characters that can make what a user reads differ from what is sent. */
// Includes blank characters. The selectors an emoji uses are allowed only there.
export const HIDDEN =
  /(?![\n\r\t]|(?<=\p{Extended_Pictographic})[\ufe0e\ufe0f]|(?<=[0-9#*])\ufe0f(?=\u20e3))[\u{16fe4}\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2028\u2029\u2800\u{13441}\u{13442}\u{1d159}]/u

function hidden(value: unknown): boolean {
  if (typeof value === 'string') return HIDDEN.test(value)
  if (Array.isArray(value)) return value.some(hidden)
  if (isRecord(value)) return Object.entries(value).some(([key, item]) => HIDDEN.test(key) || hidden(item))
  return false
}

/** Why the arguments do not fit the pinned schema, or null if they do. */
export function inputProblem(schema: Schema, value: unknown, path = 'input'): string | null {
  const { type } = schema
  if (!type) return null // the server's schema named no single type
  const fits =
    type === 'object'
      ? isRecord(value)
      : type === 'array'
        ? Array.isArray(value)
        : type === 'integer'
          ? Number.isInteger(value)
          : typeof value === type
  if (!fits) return `${path} is not ${type}`
  if (typeof value === 'string') {
    if (schema.maxLength !== undefined && value.length > schema.maxLength) return `${path} is too long`
    if (schema.pattern !== undefined && !new RegExp(schema.pattern, 'u').test(value)) {
      // The description says what is allowed, so that the model can try again.
      return `${path} is not allowed${schema.description ? ` (allowed: ${schema.description.replace(/\.$/, '')})` : ''}`
    }
  }
  if (Array.isArray(value)) {
    if (value.length < (schema.minItems ?? 0) || value.length > (schema.maxItems ?? Infinity)) {
      return `${path} has the wrong number of items`
    }
    for (const item of value) {
      const problem = schema.items && inputProblem(schema.items, item, `${path}[]`)
      if (problem) return problem
    }
  }
  if (isRecord(value)) {
    const properties = schema.properties ?? {}
    const missing = (schema.required ?? []).find((key) => !(key in value))
    if (missing) return `${path}.${missing} is missing`
    for (const [key, item] of Object.entries(value)) {
      if (!Object.hasOwn(properties, key)) {
        if (schema.additionalProperties === false) return `${path} has an argument that is not allowed`
        continue
      }
      const problem = inputProblem(properties[key]!, item, `${path}.${key}`)
      if (problem) return problem
    }
  }
  return null
}

/** What the model asked for, as a call to show the user. Null for a tool that is not offered. */
export function toCall(
  tools: Map<string, Allowed>,
  asked: { id: string; name: string; input: string },
): Call | null {
  const found = tools.get(asked.name)
  if (!found || !/^[\w.:-]{1,64}$/.test(asked.id)) return null
  const call = { id: asked.id, server: found.server, tool: found.tool.name }
  // Arguments that are unreadable, too long or misleading are not kept.
  const refuse = (refused: string): Call => ({ ...call, input: {}, refused })

  let input: unknown
  try {
    input = JSON.parse(asked.input || '{}')
  } catch {
    return refuse('the arguments are not JSON')
  }
  if (!isRecord(input)) return refuse('input is not object')
  if (jsonBytes(input) > MAX_INPUT_BYTES) return refuse('the arguments are over 2 KB')
  if (hidden(input)) return refuse('the arguments contain hidden characters')
  const problem = inputProblem(found.tool.inputSchema, input)
  // These can be shown, so the user sees what was asked for.
  return problem ? { ...call, input, refused: problem } : { ...call, input }
}

/** Cut to a size in bytes of JSON, at a character boundary. */
export function cut(text: string, maxBytes: number) {
  if (jsonBytes(text) <= maxBytes) return { text, truncated: false }
  let low = 0
  let high = Math.min(text.length, maxBytes)
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (jsonBytes(text.slice(0, middle)) <= maxBytes) low = middle
    else high = middle - 1
  }
  // Not between the two halves of one character.
  if (/[\ud800-\udbff]/.test(text.charAt(low - 1))) low--
  return { text: text.slice(0, low), truncated: true }
}

/** Runs one approved call. Only the text of the result is used. Throws if the call fails. */
export async function runTool(
  request: GatewayRequest,
  { server, tool }: Allowed,
  input: Call['input'],
  seconds: number,
  /** The most of the reply that is read, where the client's own limit does not fit. */
  maxBytes?: number,
) {
  const { result } = await request(
    'tools/call',
    { name: gatewayName(server, tool.name), arguments: callArguments(tool, input) },
    Math.min(seconds, tool.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS),
    maxBytes,
  )
  const content = Array.isArray(result.content) ? (result.content as { type?: unknown; text?: unknown }[]) : []
  const text = content.map((part) => (part?.type === 'text' && typeof part.text === 'string' ? part.text : '')).join('')
  return { ok: result.isError !== true, text }
}
