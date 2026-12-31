/** True for a write to the budget table, which most tests leave aside. */
export const isBudget = (command: unknown): boolean =>
  (command as { input?: { TransactItems?: { Update?: { TableName?: string } }[] } }).input?.TransactItems?.[0]?.Update
    ?.TableName === 'budget'
