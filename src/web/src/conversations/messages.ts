import type { Code } from './api'

/** Fixed words for each failure. Server text is never shown. */
export const REASONS: Record<Code, string> = {
  unauthorized: 'Your sign-in has expired. Sign out, then sign in again.',
  saving_unavailable: "Saving isn't available for this account.",
  not_found: 'That conversation no longer exists.',
  project_not_found: 'That project no longer exists.',
  version_conflict: 'It was changed on another device or tab.',
  delete_incomplete: 'A delete of this conversation has not finished.',
  limit_reached: 'A limit on saved conversations or saves is reached. Delete one, or start a new chat.',
  invalid_request: 'It may be too long to save.',
  unavailable: 'Saving is temporarily unavailable. Try again shortly.',
  integrity_failed: 'The stored copy failed a safety check.',
  throttled: 'Too many requests at once. Wait a few seconds and try again.',
  network: "Couldn't reach the server.",
  failed: 'The server reported an error.',
  not_verified: 'This app did not save that record as it is, so it can only be deleted.',
}

export const INSTRUCTION_REASONS: Record<Code, string> = {
  ...REASONS,
  saving_unavailable: "Custom instructions aren't available for this account.",
  version_conflict: 'They were changed on another device or tab. Save again to replace them.',
  invalid_request: 'They may be too long, or hold hidden characters.',
  unavailable: 'Custom instructions are temporarily unavailable. Try again shortly.',
}

export const MEMORY_REASONS: Record<Code, string> = {
  ...REASONS,
  saving_unavailable: "Memory isn't available for this account.",
  not_found: 'That memory no longer exists.',
  limit_reached: 'The limit on memories is reached. Delete one first.',
  invalid_request: 'It may be too long, or hold hidden characters.',
  unavailable: 'Memory is temporarily unavailable. Try again shortly.',
}

export const PROJECT_REASONS: Record<Code, string> = {
  ...REASONS,
  saving_unavailable: "Projects aren't available for this account, because it cannot save.",
  not_found: 'That project no longer exists.',
  limit_reached: 'The limit on projects is reached. Delete one first.',
  invalid_request: 'It may be too long, or hold hidden characters.',
  unavailable: 'Projects are temporarily unavailable. Try again shortly.',
}
