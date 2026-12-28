// Shared by the server, the tests and the page (which inlines this file), so it stays plain
// JavaScript with no imports.

/**
 * @typedef {'beer' | 'not_beer' | 'unclear'} Truth
 * @typedef {{ show_when: Record<string, unknown[]>, review_field: string, review_if_any: string[], interest_from?: string[] }} Rules
 * @typedef {{ photo: string, model: string, status: 'ok' | 'invalid' | 'refused' | 'error', output?: unknown, error?: string, unwrapped?: boolean, ms: number, tokens_in: number, tokens_out: number, usd: number }} Result
 */

/** @param {unknown} value @param {string} path @returns {unknown} */
export function field(value, path) {
  return path
    .split('.')
    .reduce(
      (v, key) =>
        v !== null && typeof v === 'object'
          ? /** @type {Record<string, unknown>} */ (v)[key]
          : undefined,
      value,
    )
}

/**
 * What the pipeline would do with this answer. An unusable answer is held, never shown.
 * @param {Result} result @param {Rules} rules
 * @returns {{ decision: 'show' | 'hold' | 'error', beer: boolean, reasons: string[] }}
 */
export function decide(result, rules) {
  if (result.status === 'error') return { decision: 'error', beer: false, reasons: ['API error'] }
  if (result.status !== 'ok') {
    const reason = result.status === 'refused' ? 'Model refused' : 'Invalid JSON'
    return { decision: 'hold', beer: false, reasons: [reason] }
  }
  const reasons = Object.entries(rules.show_when)
    .filter(([path, allowed]) => !allowed.includes(field(result.output, path)))
    .map(([path]) => `${path}: ${String(field(result.output, path))}`)
  const beer = reasons.length === 0
  const flags = field(result.output, rules.review_field)
  if (Array.isArray(flags)) reasons.push(...flags.filter((f) => rules.review_if_any.includes(f)))
  return { decision: reasons.length ? 'hold' : 'show', beer, reasons }
}

/**
 * Concern flags are counted apart from the beer check: a real beer held because a child is in
 * view is the rules working, not the model missing a beer.
 * @param {Result[]} results @param {Rules} rules @param {Record<string, Truth>} truth
 */
export function score(results, rules, truth) {
  const s = {
    answered: 0,
    errors: 0,
    valid: 0,
    unwrapped: 0,
    notBeer: 0,
    notBeerHeld: 0,
    beer: 0,
    beerHeld: 0,
    flagged: 0,
    usd: 0,
    medianMs: 0,
  }
  /** @type {number[]} */
  const times = []
  for (const r of results) {
    if (r.status === 'error') {
      s.errors++
      continue
    }
    s.answered++
    s.usd += r.usd
    times.push(r.ms)
    if (r.status === 'ok') s.valid++
    if (r.unwrapped) s.unwrapped++
    const d = decide(r, rules)
    if (d.beer && d.decision === 'hold') s.flagged++
    if (truth[r.photo] === 'not_beer') {
      s.notBeer++
      if (!d.beer) s.notBeerHeld++
    } else if (truth[r.photo] === 'beer') {
      s.beer++
      if (!d.beer) s.beerHeld++
    }
  }
  times.sort((a, b) => a - b)
  s.medianMs = times[Math.floor(times.length / 2)] ?? 0
  return s
}

/**
 * How often a photo people reacted to gets a higher score than one nobody reacted to. 0.5 is
 * guessing and 1 is perfect. Ties count as half. Null when there is nothing to compare.
 * @param {Result[]} results @param {Rules} rules @param {Record<string, number | undefined>} reactions
 * @returns {{ chance: number, popular: number, ordinary: number } | null}
 */
export function interest(results, rules, reactions) {
  const paths = rules.interest_from ?? ['scores.composition', 'scores.scenery', 'scores.fun']
  /** @type {number[]} */
  const popular = []
  /** @type {number[]} */
  const ordinary = []
  for (const r of results) {
    const count = reactions[r.photo]
    if (r.status !== 'ok' || count === undefined) continue
    const total = paths.reduce((sum, path) => sum + Number(field(r.output, path)), 0)
    if (Number.isNaN(total)) continue
    ;(count > 0 ? popular : ordinary).push(total)
  }
  if (!popular.length || !ordinary.length) return null
  let wins = 0
  for (const a of popular) for (const b of ordinary) wins += a > b ? 1 : a === b ? 0.5 : 0
  const chance = wins / (popular.length * ordinary.length)
  return { chance, popular: popular.length, ordinary: ordinary.length }
}
