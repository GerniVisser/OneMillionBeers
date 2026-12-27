const PHONE_PATTERNS = [
  // 27831234567@s.whatsapp.net, 27831234567:12@c.us
  /(?<!\d)\d{7,15}(?=(?::\d+)?(?:@|%40)(?:s\.whatsapp\.net|c\.us))/g,
  // Old-style group ids start with the creator's number: 27831234567-1612345678@g.us
  /(?<!\d)\d{7,15}(?=-\d{9,11}(?:@|%40)g\.us)/g,
  // The same id in photo keys written before they were hashed
  /(?<=photos\/)\d{7,15}(?=-\d{9,11}\/)/g,
]

export function maskPhones(text: string): string {
  return PHONE_PATTERNS.reduce((masked, pattern) => masked.replace(pattern, '[phone]'), text)
}

/** For pino's `formatters.log`. */
export function maskLogFields(fields: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(fields).map(([k, v]) => [k, typeof v === 'string' ? maskPhones(v) : v]),
  )
}
