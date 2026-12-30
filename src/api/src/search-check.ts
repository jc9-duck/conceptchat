/**
 * The owner's check of web search (#241): finds the tool on the Gateway and
 * makes one search, which counts against AWS's free queries or is billed. It
 * needs AWS credentials allowed bedrock-agentcore:InvokeGateway. Run from
 * src/api:
 *
 *   npm run search:check -- "$(tofu -chdir=../../infra/dev output -raw tools_gateway_url)"
 *
 * Domains given after the address must not appear in the results. Exits 1 if
 * the tool is missing, the search fails, or a result is not as expected.
 */
import { defaultProvider } from '@aws-sdk/credential-provider-node'
import { gatewayClient } from './tools/gateway'
import { checkSearch } from './tools/search-check'

async function main() {
  const [url, ...blocked] = process.argv.slice(2)
  if (!url) throw new Error('give the Gateway address, the tools_gateway_url output')
  if (!(await checkSearch(gatewayClient(url, defaultProvider()), console.log, blocked))) process.exitCode = 1
}

main().catch((error) => {
  console.error(String(error))
  process.exitCode = 1
})
