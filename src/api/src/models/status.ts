/**
 * What the scheduled model check remembers, which is the whole list the app
 * offers (#171). A model or level is offered only once it has passed, and the
 * last list is kept however old it is, so that a stopped check does not end chat.
 */
import { GetItemCommand, PutItemCommand, type DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { effortsFor, type Choice } from '../chat/catalog'
import type { ProbeResult } from '../chat/probe'
import type { Found } from './discovery'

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
}

export interface Status {
  checkedAt: string
  choices: ChoiceStatus[]
  /** Discovered models that are still listed and have answered at least once. */
  found?: Found[]
  /** When the offered models arrived on Bedrock, by ID. */
  released?: Record<string, string>
}

/** A model the app may offer, with the levels that work if its family has any. */
export type Offered = Found & { efforts?: string[] }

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
    // A model that is no longer listed still goes.
    return { checkedAt, choices, found: found.filter(({ id }) => listed.some((entry) => entry.id === id)), released }
  }
  const choices = results.map(({ choice, ok, failure }): ChoiceStatus => {
    const named = { model: choice.modelId, effort: choice.effort }
    if (ok) return { ...named, failures: 0, hidden: false }
    const before = previous?.choices.find((entry) => same(entry, choice))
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

/** The models the app may offer, and chat may call. */
export function addedModels(status: Status | null): Offered[] {
  if (!status) return []
  return (status.found ?? []).flatMap((model): Offered[] => {
    const works = (effort: string | null) =>
      status.choices.some((entry) => entry.model === model.id && entry.effort === effort && !entry.hidden)
    const levels = effortsFor(model.id)
    if (!levels.length) return works(null) ? [model] : []
    const efforts = levels.filter(works)
    return efforts.length ? [{ ...model, efforts }] : []
  })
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
