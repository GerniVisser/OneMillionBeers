# OneMillionBeers — Development Reference

## Sources of truth

Never duplicate values into docs — read the file that owns them:

| What            | Where                                             |
| --------------- | ------------------------------------------------- |
| Env vars        | `.env.example` / `.env.local.example`             |
| Env validation  | `packages/*/src/config.ts`                        |
| Port numbers    | `docker-compose.local.yml` / `docker-compose.yml` |
| Node version    | `.nvmrc`                                          |
| Package scripts | root `package.json`                               |
| CI steps        | `.github/workflows/ci.yml`                        |
| Deploy steps    | `.github/workflows/deploy.yml`                    |
| DB schema       | `db/migrations/`                                  |
| Shared types    | `packages/shared/src/`                            |
| nginx config    | `packages/gateway/`                               |
| Infrastructure  | `infra/`                                          |

---

## Workspace packages

| Package                       | Name                      | What it is                                                            | What it is not                                                                 |
| ----------------------------- | ------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `packages/backend`            | `@omb/backend`            | Fastify REST API, all business logic, PostgreSQL                      | No image handling, no WhatsApp connection                                      |
| `packages/collector-core`     | `@omb/collector-core`     | S3 photo upload, CDN purge, backend forwarding, shared Zod env config | No platform SDK, no entry point — consumed as a library by collector services  |
| `packages/collector-whatsapp` | `@omb/collector-whatsapp` | WAHA webhook server (Fastify), photo handler, entry point, Dockerfile | No business logic, no database access                                          |
| `packages/frontend`           | `@omb/frontend`           | SvelteKit SSR dashboard                                               | No business logic — thin display layer only                                    |
| `packages/gateway`            | —                         | nginx Dockerfile and configs                                          | Not a JS package — excluded from `pnpm -r` commands                            |
| `packages/photo-bench`        | `@omb/photo-bench`        | Local tool that compares vision models on the same beer photos        | Not deployed, not part of the photo pipeline                                   |
| `packages/shared`             | `@omb/shared`             | Zod schemas and inferred TypeScript types                             | No runtime deps — consumed via workspace protocol, not published to a registry |

---

## Local development modes

### Hybrid (recommended)

PostgreSQL, MinIO and WAHA run in Docker; the backend, frontend, collector and shared watcher run on the host with hot reload.

First run:

```bash
pnpm install
cp .env.local.example .env.local
pnpm build
```

`pnpm build` matters: `pnpm local` builds only `@omb/shared`, and the collector also needs a built `@omb/collector-core`.

```bash
pnpm infra:up
```

That stays in the foreground. In another terminal:

```bash
pnpm db:migrate:build
pnpm db:migrate
pnpm db:seed
```

`db:seed` is optional. It **clears all beers, users and groups** before inserting fake ones, and downloads sample photos from the internet.

```bash
pnpm local
```

| Address                         | What                                         |
| ------------------------------- | -------------------------------------------- |
| http://localhost:3001           | Frontend. Vite proxies `/api` to the backend |
| http://localhost:3000/docs      | Swagger UI on the backend                    |
| http://localhost:3100/dashboard | WAHA dashboard, for pairing a number         |
| http://localhost:9001           | MinIO console                                |

**Logging real beers locally:** pair a number in the WAHA dashboard. WAHA runs on the host network so that it can reach the collector on port 8080, which on Docker Desktop requires host networking to be enabled. Do not pair the production number here. If WAHA generates its own dashboard login, it prints it to its logs (`pnpm infra:logs`).

### Full Docker

`pnpm infra:dev:build` builds and runs nginx, the backend, the frontend, PostgreSQL and MinIO from `docker-compose.dev.yml`, served at http://localhost. Use it to test nginx config and the images. It has **no WAHA or collector**, so it cannot ingest beers.

It does not run migrations, and its PostgreSQL port is not published, so `pnpm db:migrate` cannot reach it. It does share its database volume with the hybrid setup: migrate there first, stop it with `pnpm infra:down`, then start this one. Do not run both at once.

---

## Non-obvious behaviors

**Database migrations** use Flyway via Docker. Migration files live in `db/migrations/` following Flyway naming convention (`V{n}__{description}.sql`). Never edit one that has been deployed; Flyway checks their checksums.

- **Local:** the migrations are baked into the image, so rerun `pnpm db:migrate:build` after adding one, then `pnpm db:migrate`.
- **Production:** `deploy.yml` runs `scripts/prod-db-migrate.sh` before starting the new containers. Migrations are never applied manually to prod. The old containers are still serving while a migration runs, so it must not break the code that is live. When dropping something, ship the code that stops using it first (`V17` and `V18` are an example).

**Hot reload chain:** Edit `packages/shared/src/` → `tsc --watch` recompiles to `dist/` → `tsx watch` detects the output change → backend restarts automatically. This means shared changes propagate without manual restarts. `@omb/collector-core` is not watched: after editing it, run `pnpm --filter @omb/collector-core build`.

**Zod env validation on startup:** The backend and the collector validate all required env vars via Zod before doing anything else. The process exits immediately if any are missing or wrongly typed — fail fast, not at runtime.

**The internal API needs a shared secret locally too.** `INTERNAL_API_TOKEN` is required by both `@omb/backend` and every collector, must be identical for both, and must be at least 32 characters. `.env.local.example` ships a fixed development value; production uses a random one from SSM Parameter Store. Without it the backend exits at startup, and with a mismatch every beer log is rejected with 401.

**`IDENTITY_HASH_KEY` is required by the backend and the seed script.** It keys the [hashes that stand in for phone numbers](ARCHITECTURE.md#identity-hashing). Changing it locally orphans the users already in your database.

**Git hooks** are registered by `pnpm install`. The pre-commit hook runs ESLint and Prettier on staged files.

**`@omb/shared` consumption:** Other packages consume `@omb/shared` via the workspace protocol (`workspace:*`). It is not published to any registry. All Dockerfiles that consume it use the repo root as the build context.

---

## Testing

Vitest is the test runner. The backend, frontend and both collector packages each have their own `vitest.config.ts`; `@omb/shared` has no tests. On a fresh clone run `pnpm build` first, because packages import each other's compiled output.

**Testcontainers requires Docker running** — integration tests spin up a real PostgreSQL container. This works by default on GitHub Actions. Run `pnpm -r test` locally with Docker running.

**The database is never mocked.** Integration tests for `@omb/backend` always hit a real PostgreSQL instance via Testcontainers. This is non-negotiable — the last time the DB was mocked, mock tests passed while a prod migration failed.

**A route is done when:**

1. A Zod schema in `@omb/shared` defines its request and response shape
2. Unit tests cover the business logic
3. An integration test validates the full request/response cycle against a real database (happy path + error cases)

---

## Docker conventions

- Multi-stage builds: a `builder` stage compiles TypeScript; the production stage copies only compiled JS and production dependencies
- Containers run as root; no image sets a `USER`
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

Every merge to `main` triggers a production deploy automatically once CI passes. There is no manual deploy step. Keeping `main` green is the team's highest-priority shared obligation.

---

## CI/CD contract

- CI (`ci.yml`) runs on every push and pull request: typecheck → lint → format check → full test suite (including Testcontainers integration tests)
- Deploy (`deploy.yml`) only runs after CI passes on push to `main`
- The Flyway image and the production images are first built during the deploy, so a broken Dockerfile passes CI
- Images are built for `backend`, `collector-whatsapp`, `frontend`, `gateway`, and `flyway`; pushed to GitHub Container Registry tagged with the git SHA
- Deploy pulls images, runs Flyway migrations against the production DB, starts the new containers, and checks the public health endpoints. A failed health check fails the workflow but does not roll back

See [`INFRA.md`](INFRA.md#deploys) for how the deploy reaches the server.
