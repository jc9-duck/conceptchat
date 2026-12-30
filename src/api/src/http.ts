import type { APIGatewayProxyEvent, APIGatewayProxyResult } from 'aws-lambda'

/** Lets the web app read API Gateway's request ID, for its error report (#233). */
export const corsHeaders = (origin: string | undefined): Record<string, string> =>
  origin ? { 'access-control-allow-origin': origin, 'access-control-expose-headers': 'x-amzn-RequestId' } : {}

/**
 * A JSON response for this request's API. Each API allows one browser origin,
 * set as a stage variable by OpenTofu. The request's Origin header is never
 * read, so it cannot widen what is allowed.
 */
export function respond(event: APIGatewayProxyEvent, statusCode: number, body: object): APIGatewayProxyResult {
  const origin = event.stageVariables?.allowedOrigin
  return {
    statusCode,
    headers: {
      'content-type': 'application/json',
      'cache-control': 'no-store',
      ...corsHeaders(origin),
    },
    body: JSON.stringify(body),
  }
}
