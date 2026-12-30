/**
 * The owner's read of the usage records (#254): cost per user and per session.
 * It needs AWS credentials allowed dynamodb:Scan on the audit table, and the
 * Region in AWS_REGION or the profile. Run from src/api:
 *
 *   npm run usage -- "$(tofu -chdir=../../infra/dev output -raw usage_audit_table_name)"
 */
import { DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { formatUsage, readUsage } from './audit/report'

async function main() {
  const [table, ...rest] = process.argv.slice(2)
  if (!table || rest.length) throw new Error('give the table name, the usage_audit_table_name output')
  console.log(formatUsage(await readUsage(new DynamoDBClient({}), table, new Date())))
}

main().catch((error) => {
  console.error(String(error))
  process.exitCode = 1
})
