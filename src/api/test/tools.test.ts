import { describe, expect, test } from 'vitest'
import { callArguments, checkTools, printable, SAMPLE_ARGUMENTS, schemaProblems } from '../src/tools/check'
import { gatewayName, SERVERS } from '../src/tools/config'
import { gatewayClient, MAX_RESPONSE_BYTES, parseGatewayUrl, parseReply, type GatewayRequest } from '../src/tools/gateway'

const URL_ = 'https://openchat-dev-tools-abc123.gateway.bedrock-agentcore.us-east-1.amazonaws.com/mcp'
const credentials = { accessKeyId: 'test-id', secretAccessKey: 'test-secret' }
const tools = SERVERS.flatMap((server) => server.tools.map((tool) => ({ server, tool })))

describe('config/tools.json', () => {
  test('allows exactly the four tools', () => {
    expect(tools.map(({ server, tool }) => gatewayName(server.id, tool.name))).toEqual([
      'aws-docs___aws___search_documentation',
      'aws-docs___aws___read_documentation',
      'deepwiki___read_wiki_structure',
      'deepwiki___ask_wiki_question',
    ])
  })

  test('has a sample call for every tool, and server ids a target may be named', () => {
    for (const { server, tool } of tools) {
      expect(SAMPLE_ARGUMENTS[tool.name]).toBeDefined()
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
    const extra = { name: 'deepwiki___read_wiki_contents' }
    await expect(checkTools(SERVERS, server([...listed, extra]), (line) => lines.push(line))).resolves.toBe(true)
    expect(lines).toContain('  not allowed  deepwiki___read_wiki_contents')
  })

  test('fails on a missing tool or a failed call', async () => {
    await expect(checkTools(SERVERS, server(listed.slice(1)), () => {})).resolves.toBe(false)
    await expect(checkTools(SERVERS, server(listed, true), () => {})).resolves.toBe(false)
  })

  test('notices a server that changed its arguments', () => {
    const ours = SERVERS[1]!.tools[0]!.inputSchema
    expect(schemaProblems(ours, { type: 'object', properties: { repo: { type: 'string' } }, required: ['repo'] }, [])).toEqual([
      'input.repoName is not on the server',
      'input.repo is now required',
    ])
    expect(
      schemaProblems(ours, { type: 'object', properties: { repoName: { anyOf: [{ type: 'string' }, { type: 'array' }] } } }, []),
    ).toEqual([])
  })

  test('strips terminal escape codes from server text', () => {
    expect(printable('a\u001b[2Jb\u202ec')).toBe('a [2Jb c')
  })
})
