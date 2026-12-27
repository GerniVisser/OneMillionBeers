# OneMillionBeers

A platform that sits invisibly behind WhatsApp groups. A bot number joins the group, silently logs every beer photo posted, and surfaces the data on a public web dashboard. The goal: collectively reach one million beers across all groups worldwide.

Live at [onemillionbeers.co.za](https://onemillionbeers.co.za).

## How it works

1. Add the OneMillionBeers bot number to a WhatsApp group
2. Everyone posts beer photos as normal; the bot logs each one silently
3. Visit the dashboard to see group stats, leaderboards, and the global counter ticking toward 1,000,000

## Architecture

```
WhatsApp <──> [ WAHA ] ──webhook──> [ Collector ] ──photo──> S3 ──> CloudFront ──> Browser
                                          │
                                     HTTP (metadata)
                                          ▼
Browser ──> [ nginx ] ──/api/──────> [ Backend API ] ──> PostgreSQL
                │                         ▲
                └──/──> [ Frontend ] ─────┘ (SSR)
```

## Packages

| Package                       | Description                                                                            |
| ----------------------------- | -------------------------------------------------------------------------------------- |
| `packages/backend`            | Fastify REST API: business logic, persistence, leaderboards, live stream (SSE)         |
| `packages/collector-core`     | Library shared by collectors: photo upload, CDN invalidation, forwarding to backend    |
| `packages/collector-whatsapp` | Receives WhatsApp events from [WAHA](https://waha.devlike.pro) and turns them to beers |
| `packages/frontend`           | SvelteKit server-rendered dashboard                                                    |
| `packages/gateway`            | nginx configs and image                                                                |
| `packages/shared`             | Zod schemas and inferred TypeScript types: the contract between services               |

Outside `packages/`: `db/` holds the Flyway migrations and the seed script, `infra/` the Terraform for AWS, `scripts/` the migration, tunnel and name-pool scripts.

## Local development

Requires Docker, pnpm, and the Node version in `.nvmrc`.

```bash
pnpm install
cp .env.local.example .env.local
pnpm build
```

Start PostgreSQL, MinIO and WAHA, and leave them running:

```bash
pnpm infra:up
```

In a second terminal, create the schema and optionally fill it with fake data:

```bash
pnpm db:migrate:build
pnpm db:migrate
pnpm db:seed
```

Then start the backend, frontend and collector with hot reload:

```bash
pnpm local
```

The dashboard is at http://localhost:3001. To log real beers, pair a WhatsApp number in the WAHA dashboard at http://localhost:3100/dashboard. See [`doc/DEVELOPMENT.md`](doc/DEVELOPMENT.md) for details.

## Common commands

```bash
pnpm build          # build all packages
pnpm test           # run all tests (Docker must be running)
pnpm typecheck      # type-check all packages
pnpm lint           # lint all packages
pnpm format         # format with Prettier
```

## Documentation

| Document                                     | Read it for                                                       |
| -------------------------------------------- | ----------------------------------------------------------------- |
| [`doc/VISION.md`](doc/VISION.md)             | What the product is, and what is and is not built                 |
| [`doc/ARCHITECTURE.md`](doc/ARCHITECTURE.md) | Services, data model, identity and privacy, design decisions      |
| [`doc/API.md`](doc/API.md)                   | Every endpoint, the live stream, and rules that schemas can't say |
| [`doc/COLLECTOR.md`](doc/COLLECTOR.md)       | How WhatsApp events become beers, retries, WAHA quirks            |
| [`doc/FRONTEND.md`](doc/FRONTEND.md)         | Pages, data loading, live updates, charts                         |
| [`doc/PSEUDO_NAMES.md`](doc/PSEUDO_NAMES.md) | How users get their beer-themed names                             |
| [`doc/DEVELOPMENT.md`](doc/DEVELOPMENT.md)   | Local setup, testing, CI/CD, querying production                  |
| [`doc/INFRA.md`](doc/INFRA.md)               | AWS, deploys, secrets, alarms, WAHA dashboard, recovery           |

## License

MIT
