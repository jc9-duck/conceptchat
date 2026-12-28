/** Turns a server's tools into a config entry (#150). The server wrote every word: review it. */
import type { Schema, Server, Tool } from './config'
import type { Offered } from './server'

const TOOL_NAME = /^[A-Za-z0-9_.-]{1,128}$/

/** Drops control, zero-width and text-direction characters, which can hide what a description says. */
export const visible = (text: string) => text.replace(/(?![\n\t])[\p{Cc}\p{Cf}]/gu, '')

function clean(value: unknown): unknown {
  if (typeof value === 'string') return visible(value)
  if (Array.isArray(value)) return value.map(clean)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value).map(([key, inner]) => [visible(key), clean(inner)]))
}

export function serverEntry(id: string, name: string, endpoint: string, offered: Offered[], wanted: string[]): Server {
  const tools = wanted.map((tool): Tool => {
    const found = offered.find((candidate) => candidate.name === tool)
    if (!found) throw new Error(`the server has no tool called ${tool}`)
    if (!TOOL_NAME.test(found.name)) throw new Error(`${visible(found.name)}: unusable tool name`)
    return {
      name: found.name,
      description: visible(found.description ?? ''),
      inputSchema: clean(found.inputSchema ?? { type: 'object' }) as Schema,
    }
  })
  return { id, name, endpoint, tools }
}
