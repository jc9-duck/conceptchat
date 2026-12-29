/**
 * The servers a deployed function knows: the committed ones, and your own from
 * config/tools.local.json, which the build puts in (build.mjs).
 */
import { mergeServers, SERVERS, type Server } from './config'

declare const LOCAL_TOOL_SERVERS: Server[] | undefined

export const LAMBDA_SERVERS = mergeServers(
  SERVERS,
  typeof LOCAL_TOOL_SERVERS === 'undefined' ? [] : LOCAL_TOOL_SERVERS,
)
