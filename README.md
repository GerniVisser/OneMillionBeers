# OneMillionBeers

A platform that sits invisibly behind WhatsApp groups. A bot joins the group, silently logs every beer photo posted, and surfaces the data on a public web dashboard. The goal: collectively reach one million beers across all groups worldwide.

## How it works

1. Add the OneMillionBeers bot to a WhatsApp group
2. Everyone posts beer photos as normal — the bot logs each one silently
3. Visit the dashboard to see group stats, leaderboards, and the global counter ticking toward 1,000,000

## Services

| Package                       | Description                                                                                     |
| ----------------------------- | ----------------------------------------------------------------------------------------------- |
| `packages/backend`            | Fastify REST API — business logic, data persistence, leaderboards, SSE                          |
| `packages/collector-whatsapp` | Receives WhatsApp events from WAHA, uploads beer photos to S3, forwards metadata to the backend |
| `packages/collector-core`     | S3 upload and backend forwarding, shared by all collectors                                      |
| `packages/frontend`           | SvelteKit dashboard                                                                             |
| `packages/gateway`            | nginx reverse proxy                                                                             |
| `packages/shared`             | Zod schemas and inferred TypeScript types shared across services                                |

## Tech stack

Node.js · TypeScript · Fastify · PostgreSQL · Zod · Pino · Vitest · WAHA · SvelteKit · pnpm workspaces

## Local development

Requires Docker and pnpm.

```bash
pnpm install
cp .env.local.example .env.local   # first time only
pnpm infra:up                      # PostgreSQL, MinIO and WAHA in Docker; keep it running
```

Then, in a second terminal:

```bash
pnpm db:migrate:build              # first time, and after adding a migration
pnpm db:migrate
pnpm local                         # backend, frontend and collector with hot reload
```

The dashboard is at http://localhost:3001. No cloud services or tunnelling required — WAHA connects outbound to WhatsApp directly.

On first run, pair a WhatsApp number in the WAHA dashboard (http://localhost:3100/dashboard).

## Common commands

```bash
pnpm -r build       # build all packages
pnpm -r test        # run all tests
pnpm -r lint        # lint all packages
pnpm -r typecheck   # type-check all packages
```

## Architecture

```
WhatsApp ──(outbound WebSocket)──> [ WAHA ] ──webhook──> [ Collector ] ──> S3-compatible storage
                                                              │
                                                         HTTP POST
                                                              │
                                                              ▼
                                                        [ Backend API ]
                                                              │
                                                              ▼
                                                          PostgreSQL
```

See [`doc/VISION.md`](doc/VISION.md) for the full product vision and [`doc/ARCHITECTURE.md`](doc/ARCHITECTURE.md) for the technical design.

## License

MIT
