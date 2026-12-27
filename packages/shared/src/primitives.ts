import { z } from 'zod'

export const UuidSchema = z.string().uuid()
export const IsoDatetimeSchema = z.string().datetime({ offset: true })
export const SlugSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Invalid slug format')
