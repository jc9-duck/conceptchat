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

/** The sub claim of an ID token. Not verified here: STS verifies the signature. */
export function subjectOf(token: string): unknown {
  try {
    return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')).sub
  } catch {
    return undefined
  }
}

export const idTokenOf = (headers: Record<string, string | undefined> | null | undefined) =>
  Object.entries(headers ?? {}).find(([name]) => name.toLowerCase() === 'x-id-token')?.[1]

/**
 * The caller's KMS key, from the server's own map. Null if there is none.
 * hasOwn, so that no sub can match something inherited from Object.
 */
export function keyFor(raw: string | undefined, sub: string): string | null {
  try {
    const keys = JSON.parse(raw ?? '') as Record<string, unknown>
    const key = Object.hasOwn(keys, sub) ? keys[sub] : null
    return typeof key === 'string' && key !== '' ? key : null
  } catch {
    return null
  }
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
