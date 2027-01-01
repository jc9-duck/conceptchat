import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [react()],
  // infra/deploy.sh passes every setting itself. Git ignores .env files, so a
  // deployed build reads none of them; local development still does.
  envDir: process.env.CONCEPTCHAT_DEPLOY_BUILD ? false : undefined,
  // The app client's sign-out URL is exactly http://localhost:5173/, so fail
  // rather than move to another port.
  // fs.allow: the model name comes from the reviewed config at the repository root,
  // and a test reads the defaults in variables.tf. That one file only: its folder
  // holds the ignored terraform.tfvars. The diagram (#289) and the description
  // (#291) are the main page's.
  server: { port: 5173, strictPort: true, fs: { allow: ['.', '../../config', '../../docs/architecture/implemented.svg', '../../docs/about.md', '../../docs/about.md?raw', '../../infra/dev/variables.tf', '../../infra/dev/variables.tf?raw'] } },
  preview: { port: 5173, strictPort: true },
  test: {
    environment: 'jsdom',
    setupFiles: './src/test/setup.ts',
  },
})
