/** Asks an MCP server what tools it has, with no credentials (#150). */
import { parseReply, readLimited } from './gateway'

const TIMEOUT_MS = 30_000

export type Offered = { name: string; description?: string; inputSchema?: Record<string, unknown> }

export async function serverTools(endpoint: string, send: typeof fetch = fetch) {
  const url = new URL(endpoint)
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('give an https:// address with no password')
  let session: string | null = null
  let lastId = 0

  async function post(message: object) {
    const response = await send(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...(session ? { 'mcp-session-id': session } : {}),
      },
      body: JSON.stringify({ jsonrpc: '2.0', ...message }),
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (response.status === 401 || response.status === 403) {
      throw new Error(`HTTP ${response.status}: the server wants a sign-in, which is not supported`)
    }
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    session ??= response.headers.get('mcp-session-id')
    return response
  }

  async function request(method: string, params: object) {
    const id = ++lastId
    return parseReply(await readLimited(await post({ id, method, params })), id)
  }

  const hello = await request('initialize', {
    protocolVersion: '2025-03-26',
    capabilities: {},
    clientInfo: { name: 'mcp-client', version: '1' },
  })
  await (await post({ method: 'notifications/initialized' })).body?.cancel()

  const tools: Offered[] = []
  let cursor: string | undefined
  for (let page = 0; page < 20; page++) {
    const result = await request('tools/list', cursor ? { cursor } : {})
    tools.push(...((result.tools ?? []) as Offered[]))
    cursor = result.nextCursor as string | undefined
    if (!cursor) return { version: String(hello.protocolVersion), tools }
  }
  throw new Error('tools/list did not end')
}
