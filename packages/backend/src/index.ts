import { config } from './config.js'
import { createPool } from './db/client.js'
import { secureStoredIdentities } from './db/secure-identities.js'
import { createIdentityHasher } from './lib/identity.js'
import { buildApp } from './app.js'

const pool = createPool(config.DATABASE_URL)
const app = await buildApp(
  pool,
  config.LOG_LEVEL,
  config.NODE_ENV,
  config.INTERNAL_API_TOKEN,
  config.IDENTITY_HASH_KEY,
)

// Before listening: a request handled first would not find the unconverted rows.
const secured = await secureStoredIdentities(pool, createIdentityHasher(config.IDENTITY_HASH_KEY))
if (secured.users || secured.groups) app.log.info(secured, 'Secured stored identities')

await app.listen({ port: config.PORT, host: '0.0.0.0' })
