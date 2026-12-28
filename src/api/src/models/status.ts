/**
 * What the scheduled model check remembers: what the app hides from the catalog
 * (#154), and which discovered models it adds (#162). A catalog level is hidden
 * only on evidence, so a check that is missing, old, or broken hides nothing. A
 * discovered model is offered only on evidence, so the same check adds nothing.
 */
import { GetItemCommand, PutItemCommand, type DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { allChoices, type Choice } from '../chat/catalog'
import type { ProbeResult } from '../chat/probe'
import type { Found } from './discovery'

/** A level that keeps failing for a reason that may pass is hidden after this many checks in a row. */
export const FAILURES_TO_HIDE = 3

/** Results older than this hide nothing. */
export const STALE_AFTER_MS = 3 * 24 * 60 * 60 * 1000

export interface ChoiceStatus {
  model: string
  effort: string | null
  /** Checks failed in a row. */
  failures: number
  hidden: boolean
  /** The last failure's fixed code, for the owner. */
  failure?: string
}

export interface Status {
  checkedAt: string
  /** Nothing passed in the last check, so it says nothing about any one level. */
  allFailed: boolean
  choices: ChoiceStatus[]
  /** Discovered models that are still listed and have answered at least once. */
  found?: Found[]
  /** When the offered models arrived on Bedrock, by ID. */
  released?: Record<string, string>
}

export interface Hidden {
  model: string
  effort: string | null
}

const same = (a: { model: string; effort: string | null }, choice: Choice) =>
  a.model === choice.modelId && a.effort === choice.effort

/**
 * The status after one check. "Access denied" and "not found" hide at once;
 * any other failure only after several in a row. A hidden level returns as soon
 * as it passes. A check in which nothing passed changes no level.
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
    return { checkedAt, allFailed: true, choices, found, released }
  }
  const choices = results.map(({ choice, ok, failure }): ChoiceStatus => {
    const named = { model: choice.modelId, effort: choice.effort }
    if (ok) return { ...named, failures: 0, hidden: false }
    const before = previous?.choices.find((entry) => same(entry, choice))
    const failures = (before?.failures ?? 0) + 1
    const hidden = Boolean(before?.hidden) || failure === 'model_unavailable' || failures >= FAILURES_TO_HIDE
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
    allFailed: false,
    choices,
    found,
    released: Object.fromEntries(Object.entries(dates).filter(([id]) => wanted.has(id))),
  }
}

/** Whether a status still says something. An unreadable date counts as old. */
const current = (status: Status | null, now: Date): status is Status =>
  Boolean(status && !status.allFailed && now.getTime() - Date.parse(status.checkedAt) <= STALE_AFTER_MS)

/** The discovered models the app may offer, and chat may call. */
export function addedModels(status: Status | null, now: Date): Found[] {
  if (!current(status, now)) return []
  return (status.found ?? []).filter(
    ({ id }) => !status.choices.some((entry) => entry.model === id && entry.hidden),
  )
}

/** The catalog levels the app must not offer. Never all of them. */
export function hiddenChoices(status: Status | null, now: Date): Hidden[] {
  if (!current(status, now)) return []
  const catalog = allChoices()
  const hidden = status.choices.filter((entry) => entry.hidden && catalog.some((choice) => same(entry, choice)))
  if (hidden.length >= catalog.length) return []
  return hidden.map(({ model, effort }) => ({ model, effort }))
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
