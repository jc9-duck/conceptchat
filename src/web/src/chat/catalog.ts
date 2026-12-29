// The models offered: exactly what the last model check passed (#154, #171),
// read from GET /models. None is built in. The server checks every choice again.

export interface Price {
  inputUsdPerMillion: number
  outputUsdPerMillion: number
}

/** A model as GET /models lists it, with effort levels only if its family has them. */
export interface Added {
  id: string
  name: string
  provider: string
  price: Price
  efforts?: string[]
  /** It passed the tool test (#150). */
  tools?: boolean
}

/** What the picker needs of a model. */
export interface Model {
  id: string
  name: string
  provider: string
  price: Price
  /** When it arrived on Bedrock, if the check has said. */
  released?: string
  tools?: boolean
  efforts: { level: string }[]
}

/** A model and, if it has one, an effort level. The model is empty while none is offered. */
export interface Choice {
  model: string
  effort?: string
}

// Kept once seen, so an earlier reply keeps its name and cost.
const known = new Map<string, Model>()

export const infoOf = (modelId: string): Model | undefined => known.get(modelId)

export function offered(added: Added[], released: Record<string, string> = {}): Model[] {
  return added.map(({ efforts = [], ...rest }) => {
    const model = { ...rest, released: released[rest.id], efforts: efforts.map((level) => ({ level })) }
    known.set(model.id, model)
    return model
  })
}

/** Publishers A to Z, and each one's models newest first. */
export function byProvider(models: Model[]): [string, Model[]][] {
  const newestFirst = (a: Model, b: Model) =>
    (b.released ?? '').localeCompare(a.released ?? '') || b.name.localeCompare(a.name, 'en', { numeric: true })
  const providers = [...new Set(models.map((model) => model.provider))].sort((a, b) => a.localeCompare(b, 'en'))
  return providers.map((provider) => [provider, models.filter((model) => model.provider === provider).sort(newestFirst)])
}

/** Medium, or the closest level that is offered. The API applies the same order. */
const DEFAULT_ORDER = ['medium', 'low', 'high', 'none']

/**
 * The model at its default level. A model that is unknown or not offered gives
 * the default the server named, or failing that the first one offered.
 */
export function choiceFor(modelId: string, models: Model[], fallback = ''): Choice {
  const named = (id: string) => models.find((entry) => entry.id === id)
  const model = named(modelId) ?? named(fallback) ?? models[0]
  if (!model) return { model: '' }
  return { model: model.id, effort: DEFAULT_ORDER.find((level) => model.efforts.some((e) => e.level === level)) }
}

export const nameOf = (modelId: string) => known.get(modelId)?.name ?? modelId

export const effortLabel = (level: string) => (level === 'none' ? 'Off' : level[0].toUpperCase() + level.slice(1))
