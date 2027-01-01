// #4: what the public log may say about a plan, and whether the pipeline may
// apply it. Reads `tofu show -json <plan>` and prints only actions and resource
// addresses, never a value.
//
//   tofu show -json plan | node plan-check.mjs
//
// Exit 0: may be applied. 3: blocked. Anything else: could not be read.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

// Losing any of these loses data, or a protection on it.
const data = /^(aws_kms_|aws_s3_bucket|aws_dynamodb_|aws_cognito_user_pool$|terraform_data\.invited_slot$)/

// What the pipeline ships, with the actions it may take. Everything else is
// changed by the owner with deploy.sh. The role's policy refuses it too.
const any = ['create', 'update', 'delete']
const shipped = {
  aws_s3_object: any,
  aws_lambda_function: ['update'],
  aws_lambda_permission: any,
  aws_lambda_function_event_invoke_config: ['create', 'update'],
  aws_iam_role_policy: any,
  aws_cloudfront_function: ['update'],
  aws_api_gateway_resource: any,
  aws_api_gateway_method: any,
  aws_api_gateway_integration: any,
  aws_api_gateway_method_response: any,
  aws_api_gateway_integration_response: any,
  aws_api_gateway_gateway_response: any,
  aws_api_gateway_deployment: any,
  aws_api_gateway_stage: ['create', 'update'],
  aws_api_gateway_method_settings: any,
  aws_api_gateway_rest_api: ['update'],
  aws_cloudwatch_log_group: ['create', 'update'],
  aws_cloudwatch_log_metric_filter: any,
  aws_cloudwatch_metric_alarm: ['create', 'update'],
  aws_scheduler_schedule: ['update'],
  aws_bedrockagentcore_gateway_target: any,
}

// The sign-in gates, and the roles that reach data or belong to the account.
const manual = /^aws_(lambda_function|lambda_permission|iam_role_policy)\.(pre_sign_up|pre_token|conversation_data)\b/

// A for_each key can be a hostname, an address or a server's name.
export function safeAddress(address) {
  return address.replace(/\["(.*)"\]/, (whole, key) =>
    address.startsWith('aws_s3_object.') || (/^[A-Za-z0-9_/{}-]{1,60}$/.test(key) && !/\d{12}/.test(key))
      ? whole.replaceAll('|', '_').replaceAll('`', '_').replace(/[\r\n]/g, '_')
      : '["(hidden)"]',
  )
}

export function check(plan) {
  if (!Array.isArray(plan.resource_changes)) throw new Error('not a plan')
  const changes = []
  for (const resource of plan.resource_changes) {
    const actions = resource.change.actions.filter((a) => a !== 'no-op' && a !== 'read')
    if (!actions.length) continue
    const address = safeAddress(resource.address)
    const name = `${resource.type}.${resource.name}`
    let blocked = ''
    if (actions.some((a) => a === 'delete' || a === 'forget') && data.test(resource.type === 'terraform_data' ? name : resource.type)) {
      blocked = 'would destroy or replace data, or a protection on it'
    } else if (!actions.every((a) => shipped[resource.type]?.includes(a)) || manual.test(name)) {
      blocked = 'only deploy.sh may change this'
    }
    const action = actions.length > 1 ? 'replace' : actions[0]
    changes.push({ action, address, blocked })
  }
  return changes
}

export function summary(changes) {
  if (!changes.length) return 'No resource changes.\n'
  const rows = changes.map((c) => `| ${c.action} | \`${c.address}\` | ${c.blocked} |`)
  const blocked = changes.filter((c) => c.blocked).length
  return [
    `${changes.length} resource change(s).${blocked ? ` **${blocked} blocked: nothing will be applied.**` : ''}`,
    '',
    '| Action | Resource | Blocked |',
    '| --- | --- | --- |',
    ...rows,
    '',
  ].join('\n')
}

if (import.meta.url === pathToFileURL(resolve(process.argv[1] ?? '')).href) {
  const changes = check(JSON.parse(readFileSync(0, 'utf8')))
  process.stdout.write(summary(changes))
  process.exitCode = changes.some((c) => c.blocked) ? 3 : 0
}
