/**
 * Memory records are signed (#165), as tool approval state is (chat/approval.ts),
 * with a key of their own. A user's session can write its records directly
 * (docs/adr/0001), so only a record this server signed is sent to a model.
 *
 * The signature covers the owner, the record's ID, its dates, and the encrypted
 * text, so it is checked before anything is decrypted. It cannot tell that a
 * record was deleted, or that an earlier copy of it was put back.
 */
import { createHmac, timingSafeEqual } from 'node:crypto'
import { canonical } from '../chat/approval'

export interface Signed {
  sub: string
  /** The whole sort key, so no other kind of item can pass as a memory. */
  id: string
  createdAt: string
  updatedAt: string
  sealed: Uint8Array
}

type Kind = 'memory' | 'project' | 'instructions'

/** `kind` keeps one kind of record from passing as another. */
const mac = (kind: Kind, key: string, { sub, id, createdAt, updatedAt, sealed }: Signed) =>
  createHmac('sha256', key)
    .update(canonical([kind, 1, sub, id, createdAt, updatedAt, Buffer.from(sealed).toString('base64')]))
    .digest('base64url')

const signer = (kind: Kind) => (key: string, record: Signed): string => {
  if (!key) throw new Error('not configured')
  return mac(kind, key, record)
}

const verifier = (kind: Kind) => (key: string, signature: string | undefined, record: Signed): boolean => {
  if (!key || !signature || !/^[A-Za-z0-9_-]{43}$/.test(signature)) return false
  return timingSafeEqual(Buffer.from(signature), Buffer.from(mac(kind, key, record)))
}

export const signMemory = signer('memory')
export const verifyMemory = verifier('memory')
/** Projects (#284) and custom instructions (#285) use the same key, each under its own label. */
export const signProject = signer('project')
export const verifyProject = verifier('project')
export const signInstructions = signer('instructions')
export const verifyInstructions = verifier('instructions')
