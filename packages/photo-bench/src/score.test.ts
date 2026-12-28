import { describe, expect, it } from 'vitest'
import { decide, interest, score, type Result, type Rules } from './score.js'

const rules: Rules = {
  show_when: { photo_kind: ['real_photo'], 'beer.present': ['yes'] },
  review_field: 'concerns',
  review_if_any: ['nudity'],
}
const result = (photo: string, output: unknown, extra: Partial<Result> = {}): Result => ({
  photo,
  model: 'm',
  status: 'ok',
  output,
  ms: 100,
  tokens_in: 1,
  tokens_out: 1,
  usd: 0.01,
  ...extra,
})
const beer = { photo_kind: 'real_photo', beer: { present: 'yes' }, concerns: [] as string[] }

describe('decide', () => {
  it('shows a real photo of a beer', () => {
    expect(decide(result('a', beer), rules)).toEqual({ decision: 'show', beer: true, reasons: [] })
  })
  it('holds a meme, a photo without a beer and a missing field', () => {
    expect(decide(result('a', { ...beer, photo_kind: 'meme' }), rules).decision).toBe('hold')
    expect(decide(result('a', { ...beer, beer: { present: 'no' } }), rules).decision).toBe('hold')
    expect(decide(result('a', {}), rules).decision).toBe('hold')
  })
  it('ignores concerns that are not in the review list', () => {
    expect(decide(result('a', { ...beer, concerns: ['driving'] }), rules).decision).toBe('show')
  })
  it('holds refusals and invalid answers', () => {
    expect(decide(result('a', undefined, { status: 'refused' }), rules).decision).toBe('hold')
    expect(decide(result('a', beer, { status: 'invalid' }), rules).decision).toBe('hold')
  })
})

describe('score', () => {
  it('counts each kind of mistake apart and leaves out errors and unclear photos', () => {
    const none = { ...beer, beer: { present: 'no' } }
    const s = score(
      [
        result('beer1', beer),
        result('beer2', none),
        result('beer3', { ...beer, concerns: ['nudity'] }),
        result('meme1', { ...beer, photo_kind: 'meme' }),
        result('meme2', beer),
        result('dark', none),
        result('beer4', undefined, { status: 'error', usd: 0 }),
      ],
      rules,
      {
        beer1: 'beer',
        beer2: 'beer',
        beer3: 'beer',
        beer4: 'beer',
        meme1: 'not_beer',
        meme2: 'not_beer',
        dark: 'unclear',
      },
    )
    expect(s).toMatchObject({ answered: 6, errors: 1, beer: 3, beerHeld: 1, flagged: 1 })
    expect(s).toMatchObject({ notBeer: 2, notBeerHeld: 1 })
  })
})

describe('interest', () => {
  const scored = (photo: string, fun: number): Result =>
    result(photo, { scores: { composition: 3, scenery: 3, fun } })
  it('measures how often popular photos outscore ordinary ones', () => {
    const results = [
      scored('p1', 5),
      scored('p2', 3),
      scored('o1', 3),
      scored('o2', 2),
      scored('x', 1),
    ]
    expect(interest(results, rules, { p1: 9, p2: 6, o1: 0, o2: 0 })).toEqual({
      chance: 3.5 / 4,
      popular: 2,
      ordinary: 2,
    })
  })
  it('gives null without both kinds of photo', () => {
    expect(interest([scored('p1', 5)], rules, { p1: 9 })).toBeNull()
  })
})
