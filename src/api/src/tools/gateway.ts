/** A small client for an AgentCore Gateway: MCP over HTTPS, signed with IAM (#150). */
import { createHash, createHmac } from 'node:crypto'
import { SignatureV4 } from '@smithy/signature-v4'

/** The most of a response that is read. A server decides how much it sends. */
export const MAX_RESPONSE_BYTES = 1_048_576

const PROTOCOL_VERSION = '2025-03-26'
const GATEWAY_HOST = /^[a-z0-9-]+\.gateway\.bedrock-agentcore\.([a-z0-9-]+)\.amazonaws\.com$/

type Credentials = ConstructorParameters<typeof SignatureV4>[0]['credentials']

class Sha256 {
  private readonly hash
  constructor(secret?: unknown) {
    this.hash = secret ? createHmac('sha256', secret as string | Uint8Array) : createHash('sha256')
  }
  update(data: unknown) {
    this.hash.update(data as string | Uint8Array)
  }
  async digest() {
    return new Uint8Array(this.hash.digest())
  }
}

/** Only a Gateway address: a signed request must not be sent anywhere else. */
export function parseGatewayUrl(value: string) {
  const url = new URL(value)
  const match = GATEWAY_HOST.exec(url.hostname)
  if (url.protocol !== 'https:' || !match || url.port || url.username || url.password || url.search) {
    throw new Error('not an AgentCore Gateway address')
  }
  if (!['/', '/mcp'].includes(url.pathname)) throw new Error('not an AgentCore Gateway address')
  url.pathname = '/mcp'
  return { url, region: match[1]! }
}

export async function readLimited(response: Response, maxBytes = MAX_RESPONSE_BYTES) {
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength
    if (size > maxBytes) throw new Error(`response is over ${maxBytes} bytes`)
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/** The reply to request `id`, from a JSON body or a stream of server-sent events. */
export function parseReply(body: string, id: number): Record<string, unknown> {
  const texts = body.trimStart().startsWith('{')
    ? [body]
    : body
        .split(/\r?\n\r?\n/)
        .map((event) =>
          event
            .split(/\r?\n/)
            .filter((line) => line.startsWith('data:'))
            .map((line) => line.slice(5).trimStart())
            .join('\n'),
        )
        .filter(Boolean)
  for (const text of texts) {
    const message = JSON.parse(text) as { id?: unknown; result?: unknown; error?: { code?: unknown; message?: unknown } }
    if (message.id !== id) continue
    if (message.error) throw new Error(`MCP error ${String(message.error.code)}: ${String(message.error.message)}`)
    if (message.result && typeof message.result === 'object') return message.result as Record<string, unknown>
  }
  throw new Error('the reply has no result')
}

export function gatewayClient(
  gatewayUrl: string,
  credentials: Credentials,
  send: typeof fetch = fetch,
  maxBytes = MAX_RESPONSE_BYTES,
) {
  const { url, region } = parseGatewayUrl(gatewayUrl)
  const signer = new SignatureV4({ credentials, region, service: 'bedrock-agentcore', sha256: Sha256 })
  let lastId = 0

  return async function request(method: string, params: object, timeoutSeconds: number, limit = maxBytes) {
    const id = ++lastId
    const body = JSON.stringify({ jsonrpc: '2.0', id, method, params })
    const signed = await signer.sign({
      method: 'POST',
      protocol: url.protocol,
      hostname: url.hostname,
      path: url.pathname,
      headers: {
        host: url.hostname,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': PROTOCOL_VERSION,
      },
      body,
    })
    const response = await send(url, {
      method: 'POST',
      headers: signed.headers,
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutSeconds * 1000),
    })
    const text = await readLimited(response, limit)
    if (!response.ok) throw new Error(`HTTP ${response.status}: ${text.slice(0, 500)}`)
    return { result: parseReply(text, id), bytes: Buffer.byteLength(text) }
  }
}

export type GatewayRequest = ReturnType<typeof gatewayClient>
