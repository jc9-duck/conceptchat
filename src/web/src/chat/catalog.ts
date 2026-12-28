// The models offered: the catalog (config/models.json), less any the daily check
// found not working (#154), plus the open-weight models it discovered (#162).
// The server checks every choice again.
import catalog from '../../../../config/models.json'

export const MODELS = catalog.models

/** What the picker needs of a model. */
export interface Model {
  id: string
  name: string
  provider: string
  /** When it arrived on Bedrock, if the check has said. */
  released?: string
  defaultEffort: string | null
  efforts: { level: string }[]
}

/** A discovered model. It has no effort setting. */
export interface Added {
  id: string
  name: string
  provider: string
  price: { inputUsdPerMillion: number; outputUsdPerMillion: number }
}

/** What is known of a model for names and costs. */
export interface Info {
  name: string
  price: { inputUsdPerMillion: number; outputUsdPerMillion: number; checked?: string }
  /** Unknown for a discovered model. */
  contextTokens?: number
}

// Kept once seen, so an earlier reply keeps its name and cost.
const known = new Map<string, Info & Model>(MODELS.map((entry) => [entry.id, entry]))

export const infoOf = (modelId: string): Info | undefined => known.get(modelId)

/** A model and, if it has one, an effort level. */
export interface Choice {
  model: string
  effort?: string
}

/** A level that failed the check. The effort is null for a model with no levels. */
export interface Hidden {
  model: string
  effort: string | null
}

/**
 * The catalog without the hidden levels, and without a model that has none left,
 * followed by the discovered models. Never empty: if everything would go, the
 * whole catalog is offered.
 */
export function offered(hidden: Hidden[], added: Added[] = [], released: Record<string, string> = {}): Model[] {
  const all: Model[] = MODELS
  const gone = (model: string, effort: string | null) =>
    hidden.some((entry) => entry.model === model && entry.effort === effort)
  const models = all.flatMap((model) => {
    if (model.efforts.length === 0) return gone(model.id, null) ? [] : [model]
    const efforts = model.efforts.filter(({ level }) => !gone(model.id, level))
    return efforts.length ? [{ ...model, efforts }] : []
  })
  const extra = added
    .filter(({ id }) => !all.some((model) => model.id === id))
    .map((model) => {
      const entry = { ...model, defaultEffort: null, efforts: [] }
      known.set(model.id, entry)
      return entry
    })
  const offer = [...models, ...extra]
  return (offer.length ? offer : all).map((model) => ({ ...model, released: released[model.id] }))
}

/** Publishers A to Z, and each one's models newest first. */
export function byProvider(models: Model[]): [string, Model[]][] {
  const newestFirst = (a: Model, b: Model) =>
    (b.released ?? '').localeCompare(a.released ?? '') || b.name.localeCompare(a.name, 'en', { numeric: true })
  const providers = [...new Set(models.map((model) => model.provider))].sort((a, b) => a.localeCompare(b, 'en'))
  return providers.map((provider) => [provider, models.filter((model) => model.provider === provider).sort(newestFirst)])
}

/** The wanted level if it is offered, otherwise the closest one, lower first. */
function nearestEffort(model: Model, wanted: string | undefined) {
  const order = (known.get(model.id) ?? model).efforts.map(({ level }) => level)
  const from = order.indexOf(wanted ?? model.defaultEffort ?? '')
  const distance = (level: string) => Math.abs(order.indexOf(level) - from)
  const levels = model.efforts.map(({ level }) => level)
  return levels.sort((a, b) => distance(a) - distance(b) || order.indexOf(a) - order.indexOf(b))[0]
}

/**
 * The model at its default level. A model that is unknown or not offered gives
 * the default model, or the first one offered.
 */
export function choiceFor(modelId: string = catalog.defaultModel, models: Model[] = MODELS): Choice {
  const model =
    models.find((entry) => entry.id === modelId) ?? models.find((entry) => entry.id === catalog.defaultModel) ?? models[0]
  return { model: model.id, effort: nearestEffort(model, undefined) }
}

/** The same choice if it is still offered, otherwise the closest one that is. */
export function moveToOffered(choice: Choice, models: Model[]): Choice {
  const model = models.find((entry) => entry.id === choice.model)
  if (!model) return choiceFor(choice.model, models)
  const effort = nearestEffort(model, choice.effort)
  return effort === choice.effort ? choice : { model: model.id, effort }
}

export const nameOf = (modelId: string) => known.get(modelId)?.name ?? modelId

export const effortLabel = (level: string) => (level === 'none' ? 'Off' : level[0].toUpperCase() + level.slice(1))

/** What to tell the user when the check moved their choice. */
export function movedNotice(from: Choice, to: Choice): string {
  if (from.model !== to.model) {
    return `${nameOf(from.model)} is unavailable right now, so ${nameOf(to.model)} is selected.`
  }
  return `${effortLabel(from.effort!)} effort is unavailable for ${nameOf(from.model)} right now, so ${effortLabel(to.effort!)} is selected.`
}
