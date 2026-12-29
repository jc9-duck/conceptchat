// One ES module per function, in dist/<name>/index.mjs. OpenTofu zips each one
// (infra/dev/api.tf), so the names here must match the routes there.
import { build } from 'esbuild'
import { readFile, rm } from 'node:fs/promises'

await rm('dist', { recursive: true, force: true })

// Your own MCP servers (npm run tools:add), if any: the chat function must know
// which of their tools are allowed. Git ignores the file.
const local = await readFile('../../config/tools.local.json', 'utf8').then(
  (text) => JSON.parse(text).servers,
  (error) => {
    if (error.code === 'ENOENT') return []
    throw error
  },
)
for (const name of ['health', 'me', 'chat', 'conversations', 'models', 'model-check']) {
  await build({
    entryPoints: [`src/${name}.ts`],
    outfile: `dist/${name}/index.mjs`,
    bundle: true,
    platform: 'node',
    target: 'node24',
    define: { LOCAL_TOOL_SERVERS: JSON.stringify(local) },
    format: 'esm',
    // Parts of the AWS SDK call require(), which an ES module does not have.
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
    logLevel: 'warning',
  })
}
