/**
 * Which offered model starts selected, and answers a request that names none
 * (#173). config/models.json lists what to prefer, best first: the newest
 * offered model of the first entry that has one, or failing all of them the
 * first model offered. A newer model takes over without any change here.
 */
import config from '../../../../config/models.json'

const order: { prefix: string; includes?: string }[] = config.defaultOrder

export function defaultOf(offered: { id: string; name: string }[], released: Record<string, string> = {}): string | undefined {
  // By release date, then by name with its numbers read as numbers.
  const newestFirst = (a: { id: string; name: string }, b: { id: string; name: string }) =>
    (released[b.id] ?? '').localeCompare(released[a.id] ?? '') || b.name.localeCompare(a.name, 'en', { numeric: true })
  for (const { prefix, includes = '' } of order) {
    const [best] = offered.filter(({ id }) => id.startsWith(prefix) && id.includes(includes)).sort(newestFirst)
    if (best) return best.id
  }
  return offered[0]?.id
}
