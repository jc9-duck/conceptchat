/** Compares the Gateway with config/tools.json, and calls each tool once (#150). */
import { DEFAULT_TIMEOUT_SECONDS, gatewayName, type Schema, type Server, type Tool } from './config'
import type { GatewayRequest } from './gateway'

/** Fixed, public questions. Nothing about the owner leaves. */
export const SAMPLE_ARGUMENTS: Record<string, Record<string, unknown>> = {
  aws___search_documentation: { search_phrase: 'Amazon Bedrock AgentCore Gateway' },
  aws___read_documentation: {
    requests: [{ url: 'https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/gateway.html' }],
  },
  read_wiki_structure: { repoName: 'facebook/react' },
  ask_wiki_question: { repoName: 'facebook/react', question: 'What is a fiber?' },
}

type ServerSchema = { type?: unknown; anyOf?: unknown; properties?: unknown; items?: unknown; required?: unknown }
type Listed = { name: string; inputSchema?: ServerSchema }

/** Why the server would refuse a call that our schema allows. */
export function schemaProblems(ours: Schema, theirs: ServerSchema, fixed: string[], path = 'input'): string[] {
  const options = (Array.isArray(theirs.anyOf) ? theirs.anyOf : [theirs]) as ServerSchema[]
  const match = options.find((option) => option.type === ours.type)
  if (!match) return [`${path} is not ${ours.type} on the server`]
  if (ours.type === 'array') return schemaProblems(ours.items!, (match.items ?? {}) as ServerSchema, fixed, `${path}[]`)
  if (ours.type !== 'object') return []

  const properties = (match.properties ?? {}) as Record<string, ServerSchema>
  const sent = [...Object.keys(ours.properties ?? {}), ...fixed]
  const problems = sent.filter((key) => !(key in properties)).map((key) => `${path}.${key} is not on the server`)
  for (const key of (match.required ?? []) as string[]) {
    if (!(ours.required ?? []).includes(key) && !fixed.includes(key)) problems.push(`${path}.${key} is now required`)
  }
  for (const [key, schema] of Object.entries(ours.properties ?? {})) {
    if (key in properties) {
      // Fixed item arguments belong to the items of the array of that name.
      problems.push(...schemaProblems(schema, properties[key]!, [], `${path}.${key}`))
    }
  }
  return problems
}

function toolProblems(tool: Tool, listed: Listed) {
  const theirs = listed.inputSchema ?? {}
  const problems = schemaProblems(tool.inputSchema, theirs, Object.keys(tool.fixedArguments ?? {}))
  for (const [array, fixed] of Object.entries(tool.fixedItemArguments ?? {})) {
    const items = (theirs.properties as Record<string, ServerSchema> | undefined)?.[array]?.items as ServerSchema | undefined
    const known = (items?.properties ?? {}) as Record<string, unknown>
    problems.push(...Object.keys(fixed).filter((key) => !(key in known)).map((key) => `input.${array}[].${key} is not on the server`))
  }
  return problems
}

/** The sample call with the fixed arguments added, as chat will send it. */
export function callArguments(tool: Tool, sample: Record<string, unknown>) {
  const args: Record<string, unknown> = { ...sample, ...tool.fixedArguments }
  for (const [array, fixed] of Object.entries(tool.fixedItemArguments ?? {})) {
    args[array] = (args[array] as object[]).map((item) => ({ ...item, ...fixed }))
  }
  return args
}

/** Text from a server can carry terminal escape codes. */
export const printable = (text: string) => text.replace(/[^\x20-\x7e\u00a0-\u024f]+/g, ' ')

export async function listTools(request: GatewayRequest) {
  const tools: Listed[] = []
  let cursor: string | undefined
  for (let page = 0; page < 20; page++) {
    const { result } = await request('tools/list', cursor ? { cursor } : {}, DEFAULT_TIMEOUT_SECONDS)
    tools.push(...((result.tools ?? []) as Listed[]))
    cursor = result.nextCursor as string | undefined
    if (!cursor) return tools
  }
  throw new Error('tools/list did not end')
}

/** Prints what it finds. Returns false if any tool is missing, has changed, or fails. */
export async function checkTools(servers: readonly Server[], request: GatewayRequest, print: (line: string) => void) {
  const listed = await listTools(request)
  const byName = new Map(listed.map((tool) => [tool.name, tool]))
  const allowed = new Set(servers.flatMap((server) => server.tools.map((tool) => gatewayName(server.id, tool.name))))

  print(`The Gateway offers ${listed.length} tools:`)
  for (const { name } of listed) print(`  ${allowed.has(name) ? 'allowed    ' : 'not allowed'}  ${printable(name)}`)

  let passed = true
  for (const server of servers) {
    for (const tool of server.tools) {
      const name = gatewayName(server.id, tool.name)
      print(`\n${name}`)
      const found = byName.get(name)
      if (!found) {
        passed = false
        print('  FAIL: the Gateway does not list it')
        continue
      }
      for (const problem of toolProblems(tool, found)) {
        passed = false
        print(`  FAIL: ${printable(problem)}`)
      }
      const started = Date.now()
      const seconds = () => ((Date.now() - started) / 1000).toFixed(1)
      try {
        const args = callArguments(tool, SAMPLE_ARGUMENTS[tool.name]!)
        const { result, bytes } = await request(
          'tools/call',
          { name, arguments: args },
          tool.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS,
        )
        const content = (result.content ?? []) as { type?: string; text?: string }[]
        const text = content.map((part) => (part.type === 'text' ? (part.text ?? '') : '')).join('')
        const ok = result.isError !== true && text !== ''
        passed &&= ok
        print(`  ${ok ? 'ok' : 'FAIL'}: ${seconds()} s, ${bytes} bytes, ${Buffer.byteLength(text)} of them text`)
        print(`  ${printable(text.slice(0, 300))}`)
      } catch (error) {
        passed = false
        print(`  FAIL: ${seconds()} s, ${printable(String(error))}`)
      }
    }
  }
  return passed
}
