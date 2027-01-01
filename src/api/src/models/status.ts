/**
 * What the scheduled model check remembers, which is the whole list the app
 * offers (#171). A model or level is offered only once it has passed, and the
 * last list is kept however old it is, so that a stopped check does not end chat.
 */
import { GetItemCommand, PutItemCommand, type DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { effortsFor, type Choice } from '../chat/catalog'
import type { ProbeResult } from '../chat/probe'
import type { ToolResult } from '../chat/tool-probe'
import { withinLimit, type Found } from './discovery'

/** Raise it to test every model's tool use again. */
export const TOOL_TEST_VERSION = 1

/** A level that keeps failing for a reason that may pass is hidden after this many checks in a row. */
export const FAILURES_TO_HIDE = 3

export interface ChoiceStatus {
  model: string
  effort: string | null
  /** Checks failed in a row. */
  failures: number
  hidden: boolean
  /** The last failure's fixed code, for the owner. */
  failure?: string
  /** Tool use (#150). No `passed` means it failed once and is tried once more. */
  toolTest?: { version: number; passed?: boolean }
}

export interface Status {
  checkedAt: string
  choices: ChoiceStatus[]
  /** Discovered models that are still listed and have answered at least once. */
  found?: Found[]
  /** When the offered models arrived on Bedrock, by ID. */
  released?: Record<string, string>
  /** Models the price rule has let in, which it does not judge again (#179). */
  admitted?: string[]
  /** Models it held back, each with the largest-chat cost of the default it was compared with, in USD. */
  held?: Record<string, number>
}

/**
 * A model the app may offer, with the levels that work if its family has any.
 * `tools` is set only if every offered level passed the tool test.
 */
export type Offered = Found & { efforts?: string[]; tools?: true }

const same = (a: { model: string; effort: string | null }, choice: Choice) =>
  a.model === choice.modelId && a.effort === choice.effort

/**
 * The status after one check. A level that has never passed is hidden. One that
 * has is hidden at once by "access denied" or "not found", and by any other
 * failure only after several in a row. A hidden level returns as soon as it
 * passes. A check in which nothing passed changes no level.
 */
export function nextStatus(
  previous: Status | null,
  results: ProbeResult[],
  now: Date,
  listed: Found[] = [],
  released: Record<string, string> = {},
): Status {
  const checkedAt = now.toISOString()
  if (!results.some((result) => result.ok)) {
    const { choices = [], found = [], released = {} } = previous ?? {}
    // A model that is no longer listed still goes. This check's entries are
    // kept, so that a missing price is still counted (#216).
    return { checkedAt, choices, found: listed.filter(({ id }) => found.some((entry) => entry.id === id)), released }
  }
  const choices = results.map(({ choice, ok, failure }): ChoiceStatus => {
    const before = previous?.choices.find((entry) => same(entry, choice))
    const named = { model: choice.modelId, effort: choice.effort, ...(before?.toolTest && { toolTest: before.toolTest }) }
    if (ok) return { ...named, failures: 0, hidden: false }
    const failures = (before?.failures ?? 0) + 1
    const hidden = !before || before.hidden || failure === 'model_unavailable' || failures >= FAILURES_TO_HIDE
    return { ...named, failures, hidden, failure }
  })
  const found = listed.filter(
    ({ id }) =>
      previous?.found?.some((entry) => entry.id === id) || results.some(({ choice, ok }) => ok && choice.modelId === id),
  )
  // Only for models that are offered, to keep the stored item small.
  const wanted = new Set([...choices.map((entry) => entry.model), ...found.map((entry) => entry.id)])
  const dates = { ...previous?.released, ...released }
  return {
    checkedAt,
    choices,
    found,
    released: Object.fromEntries(Object.entries(dates).filter(([id]) => wanted.has(id))),
  }
}

/** The longest reply the deployment allows. Without the setting, the longest it can be set to. */
export const outputTokens = (setting: string | undefined) => Number(setting) || 4096

/**
 * The models the app may offer, and chat may call. One whose stored price is
 * over the current limit is left out at once, with no price lookup (#179).
 */
export function addedModels(status: Status | null, maxTokens: number): Offered[] {
  if (!status) return []
  return (status.found ?? []).flatMap((model): Offered[] => {
    if (!withinLimit(model.price, maxTokens)) return []
    const offered = (effort: string | null) =>
      status.choices.find((entry) => entry.model === model.id && entry.effort === effort && !entry.hidden)
    const usesTools = (effort: string | null) => {
      const test = offered(effort)?.toolTest
      return test?.version === TOOL_TEST_VERSION && test.passed === true
    }
    const levels = effortsFor(model.id)
    if (!levels.length) return offered(null) ? [{ ...model, ...(usesTools(null) && { tools: true as const }) }] : []
    const efforts = levels.filter(offered)
    return efforts.length ? [{ ...model, efforts, ...(efforts.every(usesTools) && { tools: true as const }) }] : []
  })
}

/** A level's saved tool test, if it is of the current kind. */
const currentTest = ({ toolTest }: ChoiceStatus) => (toolTest?.version === TOOL_TEST_VERSION ? toolTest : undefined)

/**
 * The levels still to test for tool use: they passed this check and have no
 * answer yet. A model with a level already failed gets no tools, so its other
 * levels are not asked.
 */
export function toolTestsDue(status: Status, results: ProbeResult[]): Choice[] {
  const out = new Set(status.choices.filter((entry) => currentTest(entry)?.passed === false).map((entry) => entry.model))
  return results
    .filter(({ choice, ok }) => {
      const entry = status.choices.find((other) => same(other, choice))
      return ok && entry && !out.has(choice.modelId) && currentTest(entry)?.passed === undefined
    })
    .map(({ choice }) => choice)
}

/**
 * The status with this run's tool tests. A first failure is not yet an answer,
 * because one odd reply can fail a model; a second one is. A throttle or
 * timeout (`untested`) changes nothing.
 */
export function withToolTests(status: Status, results: ToolResult[]): Status {
  const choices = status.choices.map((entry): ChoiceStatus => {
    const result = results.find(({ choice }) => same(entry, choice))
    if (!result || result.verdict === 'untested') return entry
    const version = TOOL_TEST_VERSION
    if (result.usable) return { ...entry, toolTest: { version, passed: true } }
    return { ...entry, toolTest: currentTest(entry) ? { version, passed: false } : { version } }
  })
  return { ...status, choices }
}

type Client = Pick<DynamoDBClient, 'send'>

/** One item holds the whole status. */
const KEY = { id: { S: 'latest' } }

export async function readStatus(dynamo: Client, table: string): Promise<Status | null> {
  const { Item } = await dynamo.send(new GetItemCommand({ TableName: table, Key: KEY, ConsistentRead: true }))
  const value = Item?.status?.S
  if (!value) return null
  const status = JSON.parse(value) as Status
  return typeof status?.checkedAt === 'string' && Array.isArray(status.choices) ? status : null
}

export async function writeStatus(dynamo: Client, table: string, status: Status): Promise<void> {
  await dynamo.send(new PutItemCommand({ TableName: table, Item: { ...KEY, status: { S: JSON.stringify(status) } } }))
}
