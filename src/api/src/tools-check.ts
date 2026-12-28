/**
 * The owner's check of the tools Gateway (#150): lists what it offers, compares
 * it with config/tools.json, and calls each allowed tool once. It needs AWS
 * credentials allowed bedrock-agentcore:InvokeGateway. Run from src/api:
 *
 *   npm run tools:check -- "$(tofu -chdir=../../infra/dev output -raw tools_gateway_url)"
 *
 * Exits 1 if a tool is missing, has changed, or fails.
 */
import { defaultProvider } from '@aws-sdk/credential-provider-node'
import { checkTools } from './tools/check'
import { mergeServers, SERVERS } from './tools/config'
import { gatewayClient } from './tools/gateway'
import { readLocalServers } from './tools/local'

async function main() {
  const [url, ...rest] = process.argv.slice(2)
  if (!url || rest.length) throw new Error('give the Gateway address, the tools_gateway_url output')
  const request = gatewayClient(url, defaultProvider())
  if (!(await checkTools(mergeServers(SERVERS, readLocalServers()), request, console.log))) process.exitCode = 1
}

main().catch((error) => {
  console.error(String(error))
  process.exitCode = 1
})
