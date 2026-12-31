import type { Snapshot } from '../chat/store'
import { formatCost, formatCount, modelOf, spendCost, totalOf, type Spend } from '../chat/usage'

/** The line under one reply. */
export function ReplyUsage({ usage, memories }: { usage?: Spend; memories?: number }) {
  if (!usage) return <p className="message-usage">Usage wasn't recorded.</p>
  const { model, tokens } = usage
  const cost = tokens && spendCost(usage)
  return (
    <p className="message-usage">
      {modelOf(model)?.name ?? model}:{' '}
      {tokens
        ? `${formatCount(tokens.input)} input tokens, ${formatCount(tokens.output)} output tokens, ${
            cost === null ? 'cost unknown' : `estimated ${formatCost(cost)}`
          }`
        : 'usage unknown'}
      {memories ? `. Input includes ${memories === 1 ? '1 memory' : `${memories} memories`}.` : null}
    </p>
  )
}

/** What the user has left to spend (#228). Nothing for an account with no limit. */
export function BudgetLeft({ budget }: { budget?: { leftUsd: number; ofUsd: number } }) {
  if (!budget) return null
  const cents = (usd: number) => usd.toLocaleString('en-US', { style: 'currency', currency: 'USD' })
  // Rounded down, so that it never promises more than there is.
  const left = Math.floor(budget.leftUsd * 100 + 1e-6) / 100
  return (
    <p className="memory-note">
      Spending budget: {cents(left)} left of {cents(budget.ofUsd)}. It does not renew.
    </p>
  )
}

/** Totals for this conversation, and the selected model's price and limit. */
export function ConversationUsage({ state }: { state: Snapshot }) {
  const { choice, messages, spent, reopened } = state
  const model = modelOf(choice.model)
  const { input, output, cost, known, unknown } = totalOf(spent)
  // Nothing counted is not the same as nothing used.
  const nothingKnown = known === 0 && (unknown > 0 || reopened)
  const atLeast = unknown > 0 || reopened ? 'at least ' : ''

  // The latest reply's request and answer are what the conversation now holds.
  const latest = messages.findLast((message) => message.role === 'assistant' && !message.pending)
  const tokens = latest?.usage?.tokens
  const context = tokens && tokens.input + tokens.output

  const uncounted = spent.length === 0 && !reopened ? 'no replies yet' : nothingKnown ? 'unknown' : null

  return (
    <details className="usage">
      {/* Closed to leave room for the chat, so the cost is on the summary. */}
      <summary>
        <span>Usage and estimated cost</span>: {uncounted ?? `${atLeast}${formatCost(cost)}`}
      </summary>
      <dl className="usage-list">
        <dt>This conversation</dt>
        <dd>
          {uncounted ??
            `${atLeast}${formatCount(input)} input tokens, ${formatCount(output)} output tokens, ${formatCost(cost)}`}
        </dd>
        <dt>Context used</dt>
        <dd>
          {typeof context === 'number' ? `${formatCount(context)} tokens` : latest ? 'unknown' : 'no replies yet'}
        </dd>
        {model && (
          <>
            <dt>Selected model price</dt>
            <dd>
              {formatCost(model.price.inputUsdPerMillion)} input, {formatCost(model.price.outputUsdPerMillion)} output
              per million tokens (from AWS's price list)
            </dd>
          </>
        )}
      </dl>
      {unknown > 0 && (
        <p>
          Total is incomplete: usage or price is unknown for {unknown === 1 ? '1 reply' : `${unknown} replies`}.
        </p>
      )}
      {reopened && (
        <p>
          Total is incomplete: a saved conversation records only the replies it holds, not those regenerated, discarded,
          or left empty, and older saves record no usage. Saved replies are priced at today's model price, without web
          search charges.
        </p>
      )}
      <p>
        Cost is an estimate of model tokens and web searches, not a bill. It includes replies that were regenerated or
        discarded in this tab. This page forgets these figures when the tab closes, unless the conversation is saved.
        What the server records is under the Zero Data Retention switch.
      </p>
    </details>
  )
}
