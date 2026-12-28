import { describe, expect, test } from 'vitest'
import { callArguments, checkTools, printable, schemaProblems } from '../src/tools/check'
import { serverEntry, visible } from '../src/tools/add'
import { gatewayName, mergeServers, SERVERS, type Server } from '../src/tools/config'
import { gatewayClient, MAX_RESPONSE_BYTES, parseGatewayUrl, parseReply, type GatewayRequest } from '../src/tools/gateway'
import { serverTools } from '../src/tools/server'

const URL_ = 'https://openchat-dev-tools-abc123.gateway.bedrock-agentcore.us-east-1.amazonaws.com/mcp'
const credentials = { accessKeyId: 'test-id', secretAccessKey: 'test-secret' }
const tools = SERVERS.flatMap((server) => server.tools.map((tool) => ({ server, tool })))

describe('config/tools.json', () => {
  test('allows exactly these tools', () => {
    expect(tools.map(({ server, tool }) => gatewayName(server.id, tool.name))).toEqual([
      'aws-docs___aws___search_documentation',
      'aws-docs___aws___read_documentation',
    ])
  })

  test('has a sample call for every tool, and server ids a target may be named', () => {
    for (const { server, tool } of tools) {
      expect(tool.sample).toBeDefined()
      expect(server.id).toMatch(/^[0-9a-zA-Z]+(-[0-9a-zA-Z]+)*$/)
      expect(server.endpoint).toMatch(/^https:\/\//)
    }
  })

  test('adds the fixed limits to a call', () => {
    const [search, read] = SERVERS[0]!.tools
    expect(callArguments(search!, { search_phrase: 'x', limit: 50 })).toEqual({ search_phrase: 'x', limit: 3 })
    expect(callArguments(read!, { requests: [{ url: 'u', max_length: 999_999 }] })).toEqual({
      requests: [{ url: 'u', max_length: 6000 }],
    })
  })
})

describe('gateway client', () => {
  test('accepts only a Gateway address', () => {
    expect(parseGatewayUrl(URL_).region).toBe('us-east-1')
    for (const bad of [
      'https://example.com/mcp',
      'http://a.gateway.bedrock-agentcore.us-east-1.amazonaws.com/mcp',
      'https://a.gateway.bedrock-agentcore.us-east-1.amazonaws.com.example.com/mcp',
      'https://user@a.gateway.bedrock-agentcore.us-east-1.amazonaws.com/mcp',
      'https://a.gateway.bedrock-agentcore.us-east-1.amazonaws.com/other',
    ]) {
      expect(() => parseGatewayUrl(bad)).toThrow('not an AgentCore Gateway address')
    }
  })

  test('signs for bedrock-agentcore, follows no redirect, and reads an event stream', async () => {
    let sent: RequestInit | undefined
    const request = gatewayClient(URL_, credentials, async (_url, init) => {
      sent = init
      return new Response('event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{"tools":[]}}\n\n')
    })
    await expect(request('tools/list', {}, 5)).resolves.toMatchObject({ result: { tools: [] } })
    expect((sent!.headers as Record<string, string>).authorization).toMatch(/\/us-east-1\/bedrock-agentcore\/aws4_request/)
    expect(sent!.redirect).toBe('error')
  })

  test('stops reading a response that is too large', async () => {
    const request = gatewayClient(URL_, credentials, async () => new Response('x'.repeat(MAX_RESPONSE_BYTES + 1)))
    await expect(request('tools/list', {}, 5)).rejects.toThrow('over')
  })

  test('reports an MCP error', () => {
    expect(() => parseReply('{"id":1,"error":{"code":-32000,"message":"no"}}', 1)).toThrow('MCP error -32000: no')
  })
})

describe('check', () => {
  // A server that offers exactly what the file asks for.
  const listed = tools.map(({ server, tool }) => {
    const theirs = structuredClone(tool.inputSchema)
    for (const key of Object.keys(tool.fixedArguments ?? {})) theirs.properties![key] = { type: 'integer' }
    for (const [array, fixed] of Object.entries(tool.fixedItemArguments ?? {})) {
      for (const key of Object.keys(fixed)) theirs.properties![array]!.items!.properties![key] = { type: 'integer' }
    }
    return { name: gatewayName(server.id, tool.name), inputSchema: theirs }
  })
  const server = (offered: object[], isError = false): GatewayRequest => async (method) => ({
    result: method === 'tools/list' ? { tools: offered } : { isError, content: [{ type: 'text', text: 'answer' }] },
    bytes: 10,
  })

  test('passes when every tool is offered and answers', async () => {
    const lines: string[] = []
    const extra = { name: 'aws-docs___aws___retrieve_skill' }
    await expect(checkTools(SERVERS, server([...listed, extra]), (line) => lines.push(line))).resolves.toBe(true)
    expect(lines).toContain('  not allowed  aws-docs___aws___retrieve_skill')
  })

  test('fails on a missing tool or a failed call', async () => {
    await expect(checkTools(SERVERS, server(listed.slice(1)), () => {})).resolves.toBe(false)
    await expect(checkTools(SERVERS, server(listed, true), () => {})).resolves.toBe(false)
  })

  test('notices a server that changed its arguments', () => {
    const ours = { type: 'object', properties: { place: { type: 'string' } }, required: ['place'] }
    expect(schemaProblems(ours, { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] }, [])).toEqual([
      'input.place is not on the server',
      'input.city is now required',
    ])
    expect(
      schemaProblems(ours, { type: 'object', properties: { place: { anyOf: [{ type: 'string' }, { type: 'array' }] } } }, []),
    ).toEqual([])
  })

  test('strips terminal escape codes from server text', () => {
    expect(printable('a\u001b[2Jb\u202ec')).toBe('a [2Jb c')
  })
})

describe('adding a server', () => {
  const offered = [{ name: 'look_up', description: 'Look\u202e up\u200b.\nTwo.', inputSchema: { type: 'object' } }]

  test('keeps only the chosen tools, without hidden characters', () => {
    expect(serverEntry('mine', 'Mine', 'https://example.com/mcp', offered, ['look_up']).tools).toEqual([
      { name: 'look_up', description: 'Look up.\nTwo.', inputSchema: { type: 'object' } },
    ])
    expect(() => serverEntry('mine', 'Mine', 'https://example.com/mcp', offered, ['other'])).toThrow('no tool')
    expect(visible('a\u001b[2Jb')).toBe('a[2Jb')
  })

  test('a local file cannot replace a committed server or use plain http', () => {
    const local = (id: string, endpoint: string): Server => ({ id, name: id, endpoint, tools: [] })
    expect(mergeServers(SERVERS, [local('mine', 'https://example.com')])).toHaveLength(SERVERS.length + 1)
    expect(() => mergeServers(SERVERS, [local('aws-docs', 'https://example.com')])).toThrow('two servers')
    expect(() => mergeServers(SERVERS, [local('mine', 'http://example.com')])).toThrow('https://')
    expect(() => mergeServers(SERVERS, [local('a_b', 'https://example.com')])).toThrow('server id')
  })

  test('starts a session, follows pages, and follows no redirect', async () => {
    const seen: { method: string; session?: string; redirect?: string }[] = []
    const result = await serverTools('https://example.com/mcp', async (_url, init) => {
      const message = JSON.parse(init!.body as string)
      seen.push({ method: message.method, session: (init!.headers as Record<string, string>)['mcp-session-id'], redirect: init!.redirect })
      if (message.id === undefined) return new Response(null, { status: 202 })
      const answer =
        message.method === 'initialize'
          ? { protocolVersion: '2025-03-26' }
          : message.params.cursor
            ? { tools: [{ name: 'b' }] }
            : { tools: [{ name: 'a' }], nextCursor: '2' }
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: answer }), {
        headers: { 'mcp-session-id': 's1' },
      })
    })
    expect(result.tools.map((tool) => tool.name)).toEqual(['a', 'b'])
    expect(seen.map((s) => s.method)).toEqual(['initialize', 'notifications/initialized', 'tools/list', 'tools/list'])
    expect(seen[1]!.session).toBe('s1')
    expect(seen.every((s) => s.redirect === 'error')).toBe(true)
  })

  test('says when a server wants a sign-in', async () => {
    await expect(serverTools('https://example.com', async () => new Response('', { status: 401 }))).rejects.toThrow('sign-in')
  })
})
