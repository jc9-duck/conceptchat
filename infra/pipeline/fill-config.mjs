// #4: puts the four public web settings into a build made with placeholders, so
// that the build job needs no AWS access and its artifact names no account.
//
//   node fill-config.mjs <dist> <login url> <client id> <issuer> <api url>
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

// The workflow's build step uses these same four. A test compares them.
export const placeholders = {
  VITE_COGNITO_LOGIN_URL: 'https://pipeline-login.invalid',
  VITE_COGNITO_CLIENT_ID: 'pipeline-client-id-placeholder',
  VITE_COGNITO_ISSUER: 'https://pipeline-issuer.invalid',
  VITE_API_URL: 'https://pipeline-api.invalid',
}

export function fill(dist, values) {
  const names = Object.keys(placeholders)
  for (const value of values) {
    // A URL or an ID: nothing that could end a JavaScript string.
    if (!/^[A-Za-z0-9:/._-]+$/.test(value ?? '')) throw new Error('a web setting is missing or has an unexpected character')
  }
  const found = new Set()
  for (const entry of readdirSync(dist, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !/\.(js|html)$/.test(entry.name)) continue
    const file = join(entry.parentPath, entry.name)
    const before = readFileSync(file, 'utf8')
    let after = before
    names.forEach((name, i) => {
      if (!after.includes(placeholders[name])) return
      found.add(name)
      after = after.replaceAll(placeholders[name], values[i])
    })
    if (after !== before) writeFileSync(file, after)
  }
  const missing = names.filter((name) => !found.has(name))
  if (missing.length) throw new Error(`the build holds no placeholder for ${missing.join(', ')}`)
}

if (import.meta.url === pathToFileURL(resolve(process.argv[1] ?? '')).href) {
  const [dist, ...values] = process.argv.slice(2)
  fill(dist, values)
}
