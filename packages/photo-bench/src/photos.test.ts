import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { shrink } from './photos.js'

describe('shrink', () => {
  it.each([
    ['tall', 900, 1950, 473, 1024],
    ['wide', 2600, 1200, 1024, 473],
    ['small', 300, 200, 300, 200],
  ])('keeps the whole %s photo in its own shape', async (_, width, height, outW, outH) => {
    // A red frame around the edge must survive on all four sides.
    const inner = await sharp({
      create: { width: width - 80, height: height - 80, channels: 3, background: '#00f' },
    })
      .png()
      .toBuffer()
    const photo = await sharp({ create: { width, height, channels: 3, background: '#f00' } })
      .composite([{ input: inner, left: 40, top: 40 }])
      .png()
      .toBuffer()
    const { data, info } = await sharp(await shrink(photo, 1024))
      .raw()
      .toBuffer({ resolveWithObject: true })
    expect([info.width, info.height]).toEqual([outW, outH])
    const red = (x: number, y: number): boolean => data[(y * info.width + x) * info.channels]! > 200
    const [midX, midY] = [outW >> 1, outH >> 1]
    expect([red(midX, 3), red(midX, outH - 4), red(3, midY), red(outW - 4, midY)]).toEqual([
      true,
      true,
      true,
      true,
    ])
  })
})
