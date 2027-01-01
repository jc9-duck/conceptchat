/**
 * The models to offer (#162, #171): open-weight ones that Bedrock lists in this
 * Region, narrowed to the families the owner approved (config/models.json) and
 * to a price that keeps the chat cap meaningful. Being listed proves nothing:
 * the check still has to get an answer from each one.
 */
import { ListFoundationModelsCommand, type BedrockClient, type FoundationModelSummary } from '@aws-sdk/client-bedrock'
import catalog from '../../../../config/models.json'
import { MAX_TOOL_BODY_BYTES } from '../chat/limits'
import { MAX_RESULTS_BYTES } from '../chat/tool-steps'
import { systemText } from '../memory/chat'
import { allowedTools, toolSpecs } from '../tools/chat-tools'
import { SERVERS } from '../tools/config'

export interface Price {
  inputUsdPerMillion: number
  outputUsdPerMillion: number
}

export interface Found {
  id: string
  name: string
  /** The publisher, which the picker groups by. */
  provider: string
  price: Price
  /** Checks in a row that found no price (#216). `price` is then the last one known. */
  priceMissed?: number
}

/** A model already found is dropped by this many checks in a row without a price. */
export const MISSED_PRICES_TO_DROP = 3

export interface Skipped {
  id: string
  reason: 'no_price' | 'too_dear'
}

/** AWS's public price list: no credentials, and nothing is sent but the request. */
export const priceListUrl = (region: string) =>
  `https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonBedrock/current/${region}/index.json`

/** IDs and names differ between Bedrock and the price list only in these ways. */
const key = (value: string) =>
  value
    .toLowerCase()
    .replace(/(-v\d+)?:\d+$/, '')
    .replace(/[- ](instruct|it)$/, '')
    .replace(/[^a-z0-9]/g, '')

interface PriceList {
  products: Record<string, { attributes: { model?: string; usagetype: string } }>
  terms: {
    OnDemand: Record<string, Record<string, { priceDimensions: Record<string, { unit: string; pricePerUnit: { USD?: string } }> }>>
  }
}

/**
 * Standard-tier token prices by model, found by ID or by name. Where the list
 * has more than one price for a model, the highest one counts.
 */
export function readPrices(list: PriceList): Map<string, Price> {
  const seen = new Map<string, { input?: number; output?: number }>()
  for (const [sku, { attributes }] of Object.entries(list.products)) {
    // Batch, flex, priority and cache rows end differently.
    const row = /^[A-Z0-9]+-(.+?)-(input|output)-tokens(-standard)?$/i.exec(attributes.usagetype)
    if (!row) continue
    const side = row[2].toLowerCase() as 'input' | 'output'
    const names = [row[1].replace(/-mantle$/, ''), ...(attributes.model ? [attributes.model] : [])].map(key)
    for (const term of Object.values(list.terms.OnDemand[sku] ?? {})) {
      for (const { unit, pricePerUnit } of Object.values(term.priceDimensions)) {
        const per = unit.toLowerCase() === '1k tokens' ? 1000 : unit.toLowerCase() === '1m tokens' ? 1 : 0
        const price = Number(pricePerUnit.USD) * per
        if (!(price > 0)) continue
        for (const name of names) {
          const entry = seen.get(name) ?? {}
          entry[side] = Math.max(entry[side] ?? 0, price)
          seen.set(name, entry)
        }
      }
    }
  }
  const prices = new Map<string, Price>()
  for (const [name, { input, output }] of seen) {
    if (input && output) prices.set(name, { inputUsdPerMillion: input, outputUsdPerMillion: output })
  }
  return prices
}

/** The memory defaults in infra/dev/variables.tf; a test keeps them the same. Higher settings are not counted. */
export const DEFAULT_MEMORY = { maxMemories: 20, maxChars: 500 }

// The most bytes one memory character can be once quoted and sent is 3.
const fullMemory = Array<string>(DEFAULT_MEMORY.maxMemories).fill('\u20ac'.repeat(DEFAULT_MEMORY.maxChars))
const committedTools = toolSpecs(allowedTools(SERVERS, SERVERS.map(({ id }) => id)))

/**
 * The input of the largest request (#217): one that continues a tool reply,
 * with new results, full memory, and the tools in config/tools.json. Counted
 * whether or not tools are on, so that the setting does not change which models
 * are offered. Your own tool servers are not counted.
 */
export const LARGEST_INPUT_BYTES =
  MAX_TOOL_BODY_BYTES +
  MAX_RESULTS_BYTES +
  Buffer.byteLength(systemText(fullMemory, true)) +
  Buffer.byteLength(JSON.stringify(committedTools))

/** The model cost of that request and a full reply: a byte is at most a token. */
export const largestChatUsd = (price: Price, maxTokens: number) =>
  (LARGEST_INPUT_BYTES * price.inputUsdPerMillion + maxTokens * price.outputUsdPerMillion) / 1_000_000

/** Whether the largest request on this model is within the price limit. */
export const withinLimit = (price: Price, maxTokens: number) =>
  largestChatUsd(price, maxTokens) <= catalog.discovery.maxModelUsdPerChat

/** Models let in however much dearer than the default they are. The price limit still applies. */
const allowDearer: string[] = catalog.discovery.allowDearer

/**
 * Which candidates a check may ask, given the default before it (#179). A new
 * model is held back if its largest chat costs more than the configured percent
 * above the default's. Each is judged once: one already let in stays, and one
 * held back keeps being compared with the default it was first compared with,
 * so that a dearer default cannot let it in later. With no default, or if the
 * rule would leave no model, every candidate is let in.
 */
export function admit(
  found: Found[],
  {
    known,
    held,
    current,
    maxTokens,
  }: { known: Set<string>; held: Record<string, number>; current?: Price; maxTokens: number },
) {
  const percent = catalog.discovery.newModelMaxPercentAboveDefault
  const still = { ...held }
  const over: { id: string; percent: number }[] = []
  const allowed = found.filter(({ id, price }) => {
    if (!current || known.has(id) || allowDearer.includes(id)) return true
    const against = held[id] ?? largestChatUsd(current, maxTokens)
    const cost = largestChatUsd(price, maxTokens)
    if (cost <= against * (1 + percent / 100)) return true
    still[id] = against
    over.push({ id, percent: Math.ceil((cost / against - 1) * 100) })
    return false
  })
  const let_in = allowed.length ? allowed : found
  for (const { id } of let_in) delete still[id]
  return { allowed: let_in, held: still, over: allowed.length ? over : [] }
}

/** A model chat could call: text in, text streamed out, on demand, and not being retired. */
const usable = (model: FoundationModelSummary) =>
  Boolean(model.inputModalities?.includes('TEXT')) &&
  Boolean(model.outputModalities?.includes('TEXT')) &&
  !model.outputModalities?.includes('EMBEDDING') &&
  model.responseStreamingSupported === true &&
  Boolean(model.inferenceTypesSupported?.includes('ON_DEMAND')) &&
  (model.modelLifecycle?.status ?? 'ACTIVE') === 'ACTIVE'

/**
 * Which listed models are worth asking. One in `last`, the models already found,
 * keeps its last known price while the price list misses it for a check or two,
 * so that a gap or a renamed row does not remove a working model (#216).
 */
export function candidates(
  listed: FoundationModelSummary[],
  prices: Map<string, Price>,
  maxTokens: number,
  last: Found[] = [],
) {
  const { families, exclude } = catalog.discovery
  const found: Found[] = []
  const skipped: Skipped[] = []
  for (const model of listed) {
    const id = model.modelId ?? ''
    const family = families.find(({ prefix }) => id.startsWith(prefix))
    if (!family || exclude.some((part) => id.includes(part)) || !usable(model)) continue
    let price = prices.get(key(id)) ?? prices.get(key(model.modelName ?? ''))
    let priceMissed: number | undefined
    const before = price ? undefined : last.find((entry) => entry.id === id)
    if (before) {
      const missed = (before.priceMissed ?? 0) + 1
      if (missed < MISSED_PRICES_TO_DROP) [price, priceMissed] = [before.price, missed]
    }
    if (!price) skipped.push({ id, reason: 'no_price' })
    else if (!withinLimit(price, maxTokens)) skipped.push({ id, reason: 'too_dear' })
    else {
      const name = model.modelName ?? id
      const named = name.toLowerCase().includes(family.publisher.toLowerCase())
      const shown = named ? name : `${family.publisher} ${name}`
      found.push({ id, name: shown, provider: family.publisher, price, ...(priceMissed && { priceMissed }) })
    }
  }
  return { found, skipped }
}

/** When each listed model arrived on Bedrock, which the picker orders by. */
export const releases = (listed: FoundationModelSummary[]): Record<string, string> =>
  Object.fromEntries(
    listed.flatMap(({ modelId, modelLifecycle }) => {
      const at = modelLifecycle?.startOfLifeTime
      return modelId && at ? [[modelId, new Date(at).toISOString()]] : []
    }),
  )

const PRICE_TIMEOUT_MS = 30_000

export async function discover(
  bedrock: Pick<BedrockClient, 'send'>,
  get: typeof fetch,
  region: string,
  maxTokens: number,
  last: Found[] = [],
) {
  const [{ modelSummaries }, response] = await Promise.all([
    bedrock.send(new ListFoundationModelsCommand({}), { abortSignal: AbortSignal.timeout(PRICE_TIMEOUT_MS) }),
    get(priceListUrl(region), { signal: AbortSignal.timeout(PRICE_TIMEOUT_MS) }),
  ])
  if (!response.ok) throw new Error('price list unavailable')
  const listed = modelSummaries ?? []
  const prices = readPrices((await response.json()) as PriceList)
  return { ...candidates(listed, prices, maxTokens, last), released: releases(listed) }
}
