/**
 * Adds an MCP server to your own config/tools.local.json (#150). It calls the
 * server with no credentials and no AWS. Run from src/api:
 *
 *   npm run tools:add -- <id> <address>                       lists its tools, writes nothing
 *   npm run tools:add -- <id> <address> --tools a,b --name X  writes those tools
 *
 * Read the server's terms first: nothing here can tell whether you may use it.
 */
import { parseArgs } from 'node:util'
import { serverEntry, visible } from './tools/add'
import { mergeServers, SERVERS } from './tools/config'
import { LOCAL_FILE, readLocalServers, writeLocalServers } from './tools/local'
import { serverTools } from './tools/server'

async function main() {
  const { values, positionals } = parseArgs({
    options: { tools: { type: 'string' }, name: { type: 'string' } },
    allowPositionals: true,
  })
  const [id, endpoint, ...rest] = positionals
  if (!id || !endpoint || rest.length) throw new Error('give an id and an address')

  const { version, tools } = await serverTools(endpoint)
  console.log(`${tools.length} tools, MCP ${visible(version)}`)
  if (version !== '2025-03-26') console.log('WARNING: the Gateway is set to MCP 2025-03-26 (infra/dev/tools.tf).')

  if (!values.tools) {
    for (const tool of tools) console.log(`\n${visible(tool.name)}\n${visible(tool.description ?? '').slice(0, 600)}`)
    console.log('\nNothing written. Choose with --tools.')
    return
  }
  const entry = serverEntry(id, values.name ?? id, endpoint, tools, values.tools.split(','))
  const local = [...readLocalServers().filter((server) => server.id !== id), entry]
  mergeServers(SERVERS, local) // refuses a bad or taken id before anything is written
  writeLocalServers(local)
  console.log(JSON.stringify(entry, null, 2))
  console.log(`\nWritten to ${LOCAL_FILE}. Read every description above: the model will see it.`)
  console.log('Then run bash infra/deploy.sh. To have tools:check call a tool, add a "sample" of its arguments.')
}

main().catch((error) => {
  console.error(visible(String(error)))
  process.exitCode = 1
})
