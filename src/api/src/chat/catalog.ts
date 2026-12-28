/**
 * Which model and effort level a chat may use (#171). No model is named here or
 * in config/models.json to be offered: the list is what the last check passed
 * (models/status.ts). Effort levels are set per family.
 */
import config from '../../../../config/models.json'

/** One model at one effort level, as it is sent to Bedrock. */
export interface Choice {
  modelId: string
  /** Null for a model with no effort setting. */
  effort: string | null
  requestFields?: Record<string, string>
}

export type Refusal = 'unknown_model' | 'unknown_effort'

/** The levels a model's family takes; none for most. */
export const effortsFor = (modelId: string): string[] =>
  config.effortLevels.find(({ prefix }) => modelId.startsWith(prefix))?.levels ?? []

export const choiceOf = (modelId: string, effort: string | null): Choice =>
  effort === null ? { modelId, effort } : { modelId, effort, requestFields: { reasoning_effort: effort } }

/** A model at every level it takes. */
export function choicesOf(modelId: string): Choice[] {
  const levels = effortsFor(modelId)
  return levels.length ? levels.map((level) => choiceOf(modelId, level)) : [choiceOf(modelId, null)]
}

/** Medium, or the closest level that is offered. */
const DEFAULT_ORDER = ['medium', 'low', 'high', 'none']

/**
 * The request as it may be sent, given what is offered. Without a model, the
 * preferred one applies, or failing that the first.
 */
export function findChoice(
  offered: { id: string; efforts?: string[] }[],
  modelId?: string,
  effort?: string,
): Choice | Refusal {
  const named = (id: string) => offered.find((entry) => entry.id === id)
  const model = modelId === undefined ? (named(config.defaultModel) ?? offered[0]) : named(modelId)
  if (!model) return 'unknown_model'
  const levels = model.efforts ?? []
  if (!levels.length) return effort === undefined ? choiceOf(model.id, null) : 'unknown_effort'
  const wanted = effort ?? DEFAULT_ORDER.find((level) => levels.includes(level))
  return wanted !== undefined && levels.includes(wanted) ? choiceOf(model.id, wanted) : 'unknown_effort'
}
