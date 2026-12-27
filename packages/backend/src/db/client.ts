import { readFileSync } from 'node:fs'
import tls from 'node:tls'
import pg from 'pg'

const { Pool } = pg

const RDS_CA_BUNDLE = '/app/certs/rds-ca-bundle.pem'

export function createPool(connectionString: string): pg.Pool {
  // Long enough that bursty traffic reuses connections instead of handshaking anew.
  const options: pg.PoolConfig = { connectionString, idleTimeoutMillis: 300_000 }

  // RDS uses AWS's own CA, which is not in Node's trust store, so connections are verified
  // against the AWS bundle baked into the Docker image.
  if (connectionString.includes('amazonaws.com')) {
    // An sslmode in the URL would override the ssl option below.
    const url = new URL(connectionString)
    url.searchParams.delete('sslmode')
    options.connectionString = url.toString()
    options.ssl = {
      rejectUnauthorized: true,
      // Built once: a context made from the 114-cert bundle holds ~0.8 MB of native
      // memory V8 does not count, so one per connection piles up until the container is OOM-killed.
      secureContext: tls.createSecureContext({ ca: readFileSync(RDS_CA_BUNDLE, 'utf-8') }),
    }
  }

  return new Pool(options)
}

export type Queryable = Pick<pg.Pool, 'query'>

export async function withTransaction<T>(
  pool: pg.Pool,
  fn: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const result = await fn(client)
    await client.query('COMMIT')
    return result
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    client.release()
  }
}
