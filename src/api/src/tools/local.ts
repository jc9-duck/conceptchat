/** Reads and writes config/tools.local.json, for the scripts, which run from src/api. */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import type { Server } from './config'

export const LOCAL_FILE = '../../config/tools.local.json'

export function readLocalServers(path = LOCAL_FILE): Server[] {
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as { servers: Server[] }).servers : []
}

export function writeLocalServers(servers: Server[], path = LOCAL_FILE) {
  writeFileSync(path, JSON.stringify({ servers }, null, 2) + '\n')
}
