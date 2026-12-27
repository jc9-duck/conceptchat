// The models offered (config/models.json). The server checks every choice again.
import catalog from '../../../../config/models.json'

export const MODELS = catalog.models

/** A model and, if it has one, an effort level. */
export interface Choice {
  model: string
  effort?: string
}

/** The model's own default level. An unknown ID gives the default model. */
export function choiceFor(modelId: string = catalog.defaultModel): Choice {
  const model = MODELS.find((entry) => entry.id === modelId)
  if (!model) return choiceFor()
  return { model: model.id, effort: model.defaultEffort ?? undefined }
}

export const effortsOf = (modelId: string) => MODELS.find((entry) => entry.id === modelId)?.efforts ?? []

export const effortLabel = (level: string) => (level === 'none' ? 'Off' : level[0].toUpperCase() + level.slice(1))
