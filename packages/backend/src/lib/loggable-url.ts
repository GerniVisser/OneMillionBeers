/**
 * Request URLs carry phone numbers: searches in the query string, and old-style group ids
 * (`<creator's phone>-<timestamp>@g.us`) in the group sync path.
 */
export function loggableUrl(url: string): string {
  return url.split('?')[0].replace(/^(\/v1\/internal\/groups\/).+/, '$1[redacted]')
}
