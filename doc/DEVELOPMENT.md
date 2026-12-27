# OneMillionBeers — Development Reference

## Sources of truth

Never duplicate values into docs — read the file that owns them:

| What            | Where                                             |
| --------------- | ------------------------------------------------- |
| Env vars        | `.env.example` / `.env.local.example`             |
| Port numbers    | `docker-compose.local.yml` / `docker-compose.yml` |
| Node version    | `.nvmrc`                                          |
| Package scripts | root `package.json`                               |
| CI steps        | `.github/workflows/ci.yml`                        |
| Deploy steps    | `.github/workflows/deploy.yml`                    |
| DB schema       | `db/migrations/`                                  |
| Shared types    | `packages/shared/src/`                            |
| nginx config    | `packages/gateway/`                               |

---

## Workspace packages

| Package                       | Name                      | What it is                                                            | What it is not                                                                 |
| ----------------------------- | ------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `packages/backend`            | `@omb/backend`            | Fastify REST API, all business logic, PostgreSQL                      | No image handling, no WhatsApp connection                                      |
| `packages/collector-core`     | `@omb/collector-core`     | S3 photo upload, backend forwarding, shared Zod env config            | No platform SDK, no entry point — consumed as a library by collector services  |
| `packages/collector-whatsapp` | `@omb/collector-whatsapp` | WAHA webhook server (Fastify), photo handler, entry point, Dockerfile | No business logic, no database access                                          |
| `packages/frontend`           | `@omb/frontend`           | SvelteKit SSR dashboard                                               | No business logic — thin display layer only                                    |
| `packages/gateway`            | —                         | nginx Dockerfiles and nginx configs                                   | Not a JS package — excluded from `pnpm -r` commands                            |
| `packages/shared`             | `@omb/shared`             | Zod schemas and inferred TypeScript types                             | No runtime deps — consumed via workspace protocol, not published to a registry |

---

## Local development modes

**Hybrid (recommended):** Infrastructure (postgres, minio, WAHA) runs in Docker; backend, frontend, and shared watcher run on the host for native hot reload. Copy `.env.local.example` to `.env.local` on first run. See root `package.json` scripts for the exact commands (`pnpm infra:up`, `pnpm local`).

**Full Docker:** All services run in Docker — an exact-parity replica of the production topology. Useful for testing nginx config or verifying the full stack before merging. See `docker-compose.dev.yml`.

---

## Non-obvious behaviors

**Database migrations** use Flyway via Docker. Migration files live in `db/migrations/` following Flyway naming convention (`V{n}__{description}.sql`).

- **Local:** run `pnpm db:migrate:build` once (or after adding new migration files) to build the local Flyway image, then `pnpm db:migrate` to apply pending migrations. This calls `scripts/dev-db-migrate.sh`, which handles both Docker-networked and host Postgres.
- **Production:** `deploy.yml` runs `scripts/prod-db-migrate.sh` automatically via the Flyway container image before bringing up new containers. Migrations are never applied manually to prod.

**Hot reload chain:** Edit `packages/shared/src/` → `tsc --watch` recompiles to `dist/` → `tsx watch` detects the output change → backend restarts automatically. This means shared changes propagate without manual restarts.

**Zod env validation on startup:** Both services validate all required env vars via Zod before doing anything else. The process exits immediately if any are missing or wrongly typed — fail fast, not at runtime.

**The internal API needs a shared secret locally too.** `INTERNAL_API_TOKEN` is required by both `@omb/backend` and every collector, must be identical for both, and must be at least 32 characters. `.env.local.example` ships a fixed development value; production uses a random one from SSM Parameter Store. Without it the backend exits at startup, and with a mismatch every beer log is rejected with 401.

**`IDENTITY_HASH_KEY` is required by the backend and the seed script.** It keys the hashes that stand in for phone numbers (`doc/ARCHITECTURE.md`, Identity hashing). Changing it locally orphans the users already in your database.

**Git hooks registration:** `pnpm install` registers the pre-commit hook through the root `prepare` script. If it is missing, run `pnpm exec simple-git-hooks`.

**`@omb/shared` consumption:** Other packages consume `@omb/shared` via the workspace protocol (`workspace:*`). It is not published to any registry. All Dockerfiles that consume it use the repo root as the build context.

---

## Testing

Vitest is the test runner for all packages. Each package has its own `vitest.config.ts`.

**Testcontainers requires Docker running** — integration tests spin up a real PostgreSQL container. This works by default on GitHub Actions. Run `pnpm -r test` locally with Docker running.

**The database is never mocked.** Integration tests for `@omb/backend` always hit a real PostgreSQL instance via Testcontainers. This is non-negotiable — the last time the DB was mocked, mock tests passed while a prod migration failed.

**A route is done when:**

1. A Zod schema in `@omb/shared` defines its request and response shape
2. Unit tests cover the business logic
3. An integration test validates the full request/response cycle against a real database (happy path + error cases)

---

## Docker conventions

- Multi-stage builds: a `builder` stage compiles TypeScript; the production stage copies only compiled JS and production dependencies
- Production stage runs as a non-root user
- Images are never tagged `latest` — always tagged with the git SHA
- `package.json` and `pnpm-lock.yaml` are copied before source to maximise layer caching
- `@omb/shared` is not containerised — compiled and consumed at build time

---

## Analytics access (production database)

Ad-hoc analytical queries run against production over an SSM Session Manager port forward. The database stays private throughout — no public endpoint, no bastion, no inbound port. The tunnel originates from the EC2 instance, which is the only source the RDS security group accepts.

**Prerequisites (once):**

- AWS CLI configured with credentials that allow `ssm:StartSession` on the instance
- [`session-manager-plugin`](https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-working-with-install-plugin.html) installed locally

**Open a tunnel:**

```bash
pnpm db:tunnel          # localhost:15432 -> production:5432, foreground, Ctrl-C to close
LOCAL_PORT=6543 pnpm db:tunnel
```

**Set the `analytics` password (once).** Migration `V16` creates the role with grants but deliberately no password, so it cannot authenticate until you set one. This keeps the credential out of git.

Do it through the tunnel as the `omb` master user — no shell on the instance required. In a second terminal, with the tunnel open:

```bash
# Master credentials live in SSM Parameter Store; rewrite the host to the tunnel.
MASTER=$(aws ssm get-parameter --name /omb/DATABASE_URL --with-decryption \
  --region us-east-1 --query 'Parameter.Value' --output text \
  | sed -E 's#@[^:/]+:[0-9]+/#@localhost:15432/#')

NEW_PW=$(openssl rand -base64 24)
psql "$MASTER" -c "ALTER ROLE analytics PASSWORD '${NEW_PW}';"
echo "$NEW_PW"   # store this in your password manager, then clear your scrollback
```

The password is not written to SSM Parameter Store, because no service needs it — it is an operator credential only.

**Query from a second shell:**

```bash
psql "postgresql://analytics@localhost:15432/omb"
```

Any GUI client (DataGrip, DBeaver, pgAdmin) works against `localhost:15432` while the tunnel is open.

**Why a separate role rather than the app user:** the `analytics` role is `SELECT`-only, runs with `default_transaction_read_only = on`, and carries a 60-second `statement_timeout`. Production is a `db.t4g.micro` shared with the live site, so an unbounded exploratory scan is a self-inflicted outage. The credential is also independently rotatable without touching the running services.

---

## Branching strategy

The project uses trunk-based development. This suits a small team: it keeps the feedback loop short, eliminates long-lived merge conflicts, and ensures `main` is always in a releasable state.

**The rule:** `main` is production. A commit on `main` is a commitment to ship it.

### Branch naming

| Prefix   | Use for                                   |
| -------- | ----------------------------------------- |
| `feat/`  | New functionality                         |
| `fix/`   | Bug fixes                                 |
| `chore/` | Tooling, config, dependency updates, docs |

Examples: `feat/beer-count-endpoint`, `fix/s3-upload-retry`, `chore/update-vitest`.

### Deployment trigger

Every merge to `main` triggers a production deploy automatically:

There is no manual deploy step. Keeping `main` green is the team's highest-priority shared obligation.

---

## CI/CD contract

- CI (`ci.yml`) runs on every push and pull request: typecheck → lint → format check → full test suite (including Testcontainers integration tests)
- Deploy (`deploy.yml`) only runs after CI passes on push to `main`
- Images are built for `backend`, `collector-whatsapp`, `frontend`, `gateway`, and `flyway`; pushed to GitHub Container Registry tagged with the git SHA
- Deploy pulls images, runs Flyway migrations against the production DB, restarts containers, and confirms successful start via health check endpoints before the workflow succeeds
