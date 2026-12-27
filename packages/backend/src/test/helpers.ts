import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql'
import { readdir, readFile } from 'fs/promises'
import { join } from 'path'
import { createPool } from '../db/client.js'
import { createIdentityHasher } from '../lib/identity.js'
import type pg from 'pg'

/** Any 32+ char string — buildApp takes the token explicitly, so no env needed. */
export const INTERNAL_TEST_TOKEN = 'test-internal-token-at-least-32-chars-long'

/** Bearer header the collector sends on every /v1/internal/* call. */
export const internalHeaders = { authorization: `Bearer ${INTERNAL_TEST_TOKEN}` }

/** The hasher buildApp makes from the key in vitest.config.ts. */
export const testIdentity = createIdentityHasher(process.env.IDENTITY_HASH_KEY ?? '')

let container: StartedPostgreSqlContainer | null = null
let pool: pg.Pool | null = null

export async function startDb(): Promise<pg.Pool> {
  container = await new PostgreSqlContainer('postgres:16-alpine').start()
  pool = createPool(container.getConnectionUri())
  await runMigrations(pool)
  return pool
}

export async function stopDb(): Promise<void> {
  await pool?.end()
  pool = null
  await container?.stop()
  container = null
}

export async function clearTables(p: pg.Pool): Promise<void> {
  await p.query('TRUNCATE beer_logs, beer_log_revocations, users, groups RESTART IDENTITY CASCADE')
}

async function runMigrations(p: pg.Pool): Promise<void> {
  const migrationsDir = join(process.cwd(), '../../db/migrations')
  const files = (await readdir(migrationsDir))
    .filter((f) => /^V\d+__.*\.sql$/.test(f))
    .sort((a, b) => {
      const version = (name: string) => parseInt(name.replace(/^V(\d+)__.*/, '$1'), 10)
      return version(a) - version(b)
    })
  for (const file of files) {
    const sql = await readFile(join(migrationsDir, file), 'utf-8')
    await p.query(sql)
  }
}

let messageSeq = 0

/** Ingestion dedups on message id, so every seeded beer needs a fresh one. */
export function nextMessageId(): string {
  return `MSG${(++messageSeq).toString().padStart(6, '0')}`
}
