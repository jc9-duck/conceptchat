/**
 * The caller's own AWS session. A function holds no access to anyone's data: it
 * trades the caller's ID token for credentials limited to that caller.
 */
import { AssumeRoleWithWebIdentityCommand, type STSClient } from '@aws-sdk/client-sts'

/** A refusal with a fixed code. It never carries content. */
export class Refused extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code)
  }
}

export interface Credentials {
  accessKeyId: string
  secretAccessKey: string
  sessionToken: string
}

/** The claim the pre-token function adds for an invited user (#234). */
export const SLOT_CLAIM = 'https://aws.amazon.com/tags/principal_tags/openchat_slot'

/** An ID token's claims. Not verified here: STS verifies the signature. */
function claimsOf(token: string | undefined): Record<string, unknown> | undefined {
  try {
    const claims: unknown = JSON.parse(Buffer.from(token!.split('.')[1], 'base64url').toString('utf8'))
    return typeof claims === 'object' && claims !== null ? (claims as Record<string, unknown>) : undefined
  } catch {
    return undefined
  }
}

export const subjectOf = (token: string): unknown => claimsOf(token)?.sub

export const idTokenOf = (headers: Record<string, string | undefined> | null | undefined) =>
  Object.entries(headers ?? {}).find(([name]) => name.toLowerCase() === 'x-id-token')?.[1]

/** hasOwn, so that no name can match something inherited from Object. */
function lookUp(raw: string | undefined, name: string): string | null {
  try {
    const keys = JSON.parse(raw ?? '') as Record<string, unknown>
    const key = Object.hasOwn(keys, name) ? keys[name] : null
    return typeof key === 'string' && key !== '' ? key : null
  } catch {
    return null
  }
}

/**
 * The caller's KMS key, from the server's own maps. Null if there is none.
 *
 * A mapped sub comes first (USER_KEYS). Otherwise, for an invited user, the
 * slot tag in the caller's ID token picks it (SLOT_KEYS). The tag is read
 * unverified, only to choose a key: STS verifies the token, and the key's
 * policy allows only sessions that carry that tag.
 */
export function keyFor(env: Record<string, string | undefined>, sub: string, idToken: string | undefined): string | null {
  const mapped = lookUp(env.USER_KEYS, sub)
  if (mapped) return mapped
  const claims = claimsOf(idToken)
  const slot = claims?.sub === sub ? claims[SLOT_CLAIM] : undefined
  return typeof slot === 'string' ? lookUp(env.SLOT_KEYS, slot) : null
}

/** Without this token nothing works. A `policy` narrows the session further. */
export async function userCredentials(
  sts: Pick<STSClient, 'send'>,
  { roleArn, sessionName, idToken, policy }: { roleArn: string | undefined; sessionName: string; idToken: string; policy?: string },
): Promise<Credentials> {
  try {
    const { Credentials: issued } = await sts.send(
      new AssumeRoleWithWebIdentityCommand({
        RoleArn: roleArn,
        RoleSessionName: sessionName,
        WebIdentityToken: idToken,
        DurationSeconds: 900,
        ...(policy && { Policy: policy }),
      }),
    )
    return {
      accessKeyId: issued!.AccessKeyId!,
      secretAccessKey: issued!.SecretAccessKey!,
      sessionToken: issued!.SessionToken!,
    }
  } catch (error) {
    const name = (error as Error)?.name
    if (name === 'ExpiredTokenException' || name === 'InvalidIdentityTokenException') throw new Refused(401, 'unauthorized')
    if (name === 'AccessDenied' || name === 'AccessDeniedException') throw new Refused(403, 'saving_unavailable')
    throw new Refused(503, 'unavailable')
  }
}
