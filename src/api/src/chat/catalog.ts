/**
 * The reviewed models (config/models.json). A browser may name one of these and
 * one of its effort levels, or a discovered model that the last check passed
 * (handle.ts). Nothing else reaches Bedrock.
 */
import catalog from '../../../../config/models.json'

/** One model at one effort level, as it is sent to Bedrock. */
export interface Choice {
  modelId: string
  /** Null for a model with no effort setting. */
  effort: string | null
  requestFields?: Record<string, string>
}

export type Refusal = 'unknown_model' | 'unknown_effort'

/** Without a model or level, the reviewed default applies. */
export function findChoice(modelId: string = catalog.defaultModel, effort?: string): Choice | Refusal {
  const model = catalog.models.find((entry) => entry.id === modelId)
  if (!model) return 'unknown_model'
  const wanted = effort ?? model.defaultEffort
  if (wanted === null) return { modelId: model.id, effort: null }
  const found = model.efforts.find((entry) => entry.level === wanted)
  return found ? { modelId: model.id, effort: found.level, requestFields: found.request } : 'unknown_effort'
}

/** Every model at every level it offers. */
export function allChoices(): Choice[] {
  return catalog.models.flatMap((model) => {
    const levels = model.efforts.length ? model.efforts.map((entry) => entry.level) : [undefined]
    return levels.map((level) => findChoice(model.id, level) as Choice)
  })
}
