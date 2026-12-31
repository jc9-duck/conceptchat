/**
 * The owner's view and control of the spending budgets (#228). It needs AWS
 * credentials allowed to read and update the budget table, and the Region in
 * AWS_REGION or the profile. Run from src/api, with the table's name from
 * `tofu -chdir=../../infra/dev output -raw tester_budget_table_name`:
 *
 *   npm run budget -- <table> list
 *   npm run budget -- <table> set <sub> 10
 *   npm run budget -- <table> add <sub> 5
 *   npm run budget -- <table> remove <sub>
 *   npm run budget -- <table> exempt <sub>
 */
import { DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { changeBudget, formatBudget, listBudgets, readCommand, USAGE } from './budget/admin'

async function main() {
  const [table, ...args] = process.argv.slice(2)
  if (!table) throw new Error(USAGE)
  const command = readCommand(args)
  const client = new DynamoDBClient({})
  if (command.command === 'list') {
    const all = await listBudgets(client, table)
    console.log(all.map((one) => formatBudget(one.sub, one)).join('\n') || 'No budgets yet.')
    return
  }
  console.log(formatBudget(command.sub, await changeBudget(client, table, command.sub, command)))
}

main().catch((error) => {
  console.error(String(error))
  process.exitCode = 1
})
