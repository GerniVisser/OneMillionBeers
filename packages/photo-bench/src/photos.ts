import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import sharp from 'sharp'
import { DATA, type Photo } from './files.js'

const BASE = process.env.PHOTO_BASE_URL || 'https://img.onemillionbeers.co.za/photos/'

const escapeXml = (text: string): string =>
  text.replace(/[<>&"']/g, (char) => `&#${char.charCodeAt(0)};`)

/** Applies the recipe that turns a beer photo into a crop, a meme or a screenshot. */
export async function makeImage(source: Buffer, make: NonNullable<Photo['make']>): Promise<Buffer> {
  const upright = await sharp(source).rotate().toBuffer({ resolveWithObject: true })
  const { width, height } = upright.info
  if (make.crop) {
    const [x, y, w, h] = make.crop
    return sharp(upright.data)
      .extract({
        left: Math.floor(x * width),
        top: Math.floor(y * height),
        width: Math.floor(w * width),
        height: Math.floor(h * height),
      })
      .toBuffer()
  }
  if (make.meme) {
    const line = (text: string, y: number): string => {
      const size = Math.min(width * 0.12, (width * 1.45) / text.length)
      return `<text x="50%" y="${y}" font-size="${size}" stroke-width="${size / 9}">${escapeXml(text)}</text>`
    }
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
      <g font-family="Impact, DejaVu Sans, Arial, sans-serif" font-weight="bold" fill="#fff"
        stroke="#000" paint-order="stroke" text-anchor="middle">
        ${line(make.meme[0], height * 0.12)}${line(make.meme[1], height * 0.94)}
      </g></svg>`
    return sharp(upright.data)
      .composite([{ input: Buffer.from(svg) }])
      .toBuffer()
  }
  const [w, h] = [1080, 2160]
  const photo = await sharp(upright.data).resize(860, 1240, { fit: 'cover' }).toBuffer()
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
    <rect width="100%" height="100%" fill="#ece5dd"/><rect width="100%" height="250" fill="#075e54"/>
    <g font-family="DejaVu Sans, Arial, sans-serif" fill="#fff">
      <text x="50" y="60" font-size="36">17:42</text><text x="900" y="60" font-size="36">5G 82%</text>
      <text x="50" y="185" font-size="58">&lt;</text><circle cx="165" cy="165" r="50" fill="#b9d6d2"/>
      <text x="245" y="185" font-size="50">${escapeXml(make.screenshot ?? '')}</text></g>
    <rect x="50" y="330" width="900" height="1390" rx="24" fill="#fff"/>
    <text x="75" y="1690" font-family="DejaVu Sans, Arial" font-size="40" fill="#333">Cheers everyone!</text>
    <rect x="50" y="1980" width="820" height="110" rx="55" fill="#fff"/>
    <text x="105" y="2050" font-family="DejaVu Sans, Arial" font-size="40" fill="#888">Message</text>
    <circle cx="960" cy="2035" r="55" fill="#128c7e"/></svg>`
  return sharp(Buffer.from(svg))
    .composite([{ input: photo, left: 70, top: 350 }])
    .png()
    .toBuffer()
}

/** The stored file exactly as it is: not cropped, resized or re-encoded. */
export async function original(photo: Photo): Promise<Buffer> {
  if (isAbsolute(photo.key)) return readFile(photo.key)
  const response = await fetch(new URL(photo.key, BASE), { signal: AbortSignal.timeout(60_000) })
  if (!response.ok) throw new Error(`Photo download failed with HTTP ${response.status}`)
  return Buffer.from(await response.arrayBuffer())
}

/** Fits the whole photo inside px by px in its own shape: no cropping and no borders. */
export function shrink(image: Buffer, px: number): Promise<Buffer> {
  return sharp(image)
    .rotate()
    .resize({ width: px, height: px, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 85 })
    .toBuffer()
}

/** The photo as the models see it: upright, shrunk, and re-encoded without its metadata. */
export async function loadPhoto(photo: Photo, px: number): Promise<Buffer> {
  const recipe = createHash('sha256')
    .update(JSON.stringify([photo.key, photo.make ?? null, px]))
    .digest('hex')
  const file = join(DATA, 'photos', `${recipe.slice(0, 32)}.jpg`)
  try {
    return await readFile(file)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
  }
  const source = await original(photo)
  const jpeg = await shrink(photo.make ? await makeImage(source, photo.make) : source, px)
  await mkdir(join(DATA, 'photos'), { recursive: true })
  // Models ask for the same photo at once, so never expose a half-written file.
  const partial = `${file}.${randomUUID()}`
  await writeFile(partial, jpeg)
  await rename(partial, file)
  return jpeg
}
