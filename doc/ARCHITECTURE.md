# OneMillionBeers — Architecture

Last updated: 2026-03-18

## System overview

```
Messaging platform ──> [ Collector Service ] ──> S3-compatible
   (WhatsApp)                   │                   object storage
                          HTTP POST                  (beer photos)
                          (metadata + photoUrl)
                                │
                                ▼
Browser ──(HTTPS)──> [ nginx ] ──/api/──> [ Backend API Service ]
                         │                          │
                         └────/──> [ SvelteKit      ▼
                                     Frontend ]  PostgreSQL
                                                 (app data)
```

---

## Service responsibilities

| Service             | Owns                                                                                             | Does NOT own                                            |
| ------------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------- |
| **Collectors**      | Platform connection (e.g. WhatsApp), photo upload to storage, forwarding metadata to Backend API | Business logic, database, any data beyond what it sends |
| **Backend API**     | All business logic, database reads/writes, REST API, SSE stream                                  | Image data — photos arrive as a URL only                |
| **Frontend**        | Display layer, SSR rendering, real-time UI updates                                               | Business logic — all data comes from the API            |
| **Gateway (nginx)** | SSL termination, routing `/api/*` to backend, `/` to frontend                                    | Any application logic                                   |

The Collector is not exposed via nginx — it has no public interface.

---

## Data flow: message ingestion

1. Collector receives a group message containing a photo from the messaging platform
2. Collector ignores non-group messages, messages without photos
3. Collector uploads the image buffer directly to S3-compatible storage, receives a public URL
4. Collector POSTs metadata (platform group ID, sender identity, timestamp, photo URL) to `POST /v1/internal/beer-log` on the Backend API — no image data in this call
5. Backend API validates the request (Zod)
6. Backend API hashes the sender identity (see Identity hashing) and looks up or creates a User record
7. Backend API hashes the platform group ID and looks up or creates a Group record
8. Backend API inserts a BeerLog row (including the photo URL from step 4)
9. Backend API broadcasts the updated count to all connected SSE clients
10. Backend API returns 201

### Reactions

The collector also forwards emoji reactions in groups to `POST /v1/internal/beer-log/reaction`.
The backend stores a reaction only when its target is a beer log, so reactions to anything
else are dropped. WhatsApp names the reactor only by LID (a device-linked id, not a phone
number). The collector maps it to a phone from the LID and `participantAlt` pairs it sees on
group messages. Failing that, it uses the group's participant list (`/groups/{id}/participants/v2`).
A reactor it cannot map is dropped.

---

## Data model

Four entities. See `db/migrations/` for schemas.

**Group** — a messaging group connected to the platform. Has a slug used in public URLs (`/groups/[slug]`). Identified internally by the keyed hash of its platform group ID (`source_group_id`).

**User** — a participant who has logged a beer or reacted to one. Identified by a keyed hash of their platform identity (e.g. phone number) — the number itself is never stored or logged. Has a slug for public URLs (`/users/[slug]`). Created automatically on their first beer log or reaction — no signup.

**BeerLog** — a single beer photo. Belongs to one User and one Group. Stores the public photo URL and two timestamps: when the WhatsApp message was sent, and when the record was inserted.

**BeerLogReaction** — one User's emoji reaction to a BeerLog. Each person has at most one per photo: a new reaction replaces the old one, and a removed one is kept with a null emoji. Deleted along with its BeerLog.

---

## API structure

All endpoints are prefixed `/v1/`. Breaking changes introduce `/v2/` without removing `/v1/`.

| Group        | Endpoints                                                 | Consumer                                                            |
| ------------ | --------------------------------------------------------- | ------------------------------------------------------------------- |
| **Internal** | Beer log ingestion, group metadata sync                   | Collector only — blocked at the gateway, bearer-token authenticated |
| **Groups**   | Group info, photo feed, leaderboard                       | Frontend                                                            |
| **Users**    | User profile, stats                                       | Frontend                                                            |
| **Global**   | Global count, global feed, global leaderboard, SSE stream | Frontend                                                            |

Full endpoint shapes are defined in `packages/shared/src/` (Zod schemas). The schema is the contract — this document does not duplicate it.

A `/health` endpoint is registered at the root (no version prefix) and returns `{ status: "ok" }`. It is used by infrastructure health checks and is not part of the versioned API contract.

### Internal API protection

`/v1/internal/*` is the write surface — it creates and deletes beer logs and rewrites group metadata. Only a collector on the Docker network ever calls it. It is protected by two independent layers, because until v0.6.6 it was protected by neither:

1. **Gateway.** `location ~* ^/api/v1/internal { return 404; }` in every nginx config, matched before the general `/api/` proxy. A case-insensitive regex, so the block does not depend on the backend's router also being case-sensitive.
2. **Application.** Both internal route plugins register an `onRequest` hook (`lib/internal-auth.ts`) requiring `Authorization: Bearer $INTERNAL_API_TOKEN`, compared in constant time. It fails closed: an unset token rejects every request rather than accepting anonymous writes.

The collector reaches the backend directly at `http://backend:3000`, never through nginx, so the gateway block costs nothing legitimate.

**Do not rely on either layer alone.** The original design relied solely on "not routed via nginx" — a claim this document asserted and the deployed `location /api/` block silently contradicted, leaving forged and deleted beer logs one unauthenticated request away from the open internet.

---

## Architectural decisions

### SSE over WebSockets

The real-time stream is unidirectional — the server pushes count and feed updates, the client never sends data over the persistent connection. WebSockets would add handshake overhead and bidirectional complexity for no benefit. SSE requires no client library and reconnects automatically.

### Provider-agnostic object storage

All storage calls use the S3 API. The provider is determined entirely by environment variables (see `.env.example`). Swapping AWS S3 for Cloudflare R2 or MinIO is a config change, not a code change. No provider-specific SDK in application code.

### Identity hashing

Phone numbers are never stored. At ingestion the Backend API replaces the sender's platform identity with `HMAC-SHA256(IDENTITY_HASH_KEY, SHA-256(id))` (`lib/identity.ts`) and keeps only that and the country code. The Collector discards the number after forwarding, apart from an in-memory LID-to-phone map used for reactions.

- **Why keyed.** There are few enough phone numbers to hash them all, so a plain SHA-256 can be reversed by trying each one. That search needs the key, which lives in SSM and never in the database, so a leaked database or backup does not reveal numbers.
- **Phone search** hashes the number being searched and compares hashes. It still confirms whether a given number has a profile; that is the feature.
- **Group IDs are hashed too.** Old-style WhatsApp group IDs start with the creator's phone number. For the same reason a group ID is never used in a public name, slug or storage key.
- **Logs.** The backend and nginx log URLs without query strings, and the collector masks phone numbers (`mask-phones.ts`). One gap remains: nginx's error log, whose format is fixed, records the full URL of a phone search that fails to reach the backend. It expires after 14 days.
- **The key is permanent.** Changing or losing it disconnects every existing user and group from their history.

Rows from before v0.7.29 are converted when the backend starts (`db/secure-identities.ts`). WAHA, the WhatsApp client itself, keeps its own session data and logs, which this does not cover.

### Schema-first contract

Zod schemas in `@omb/shared` are defined before routes are built. Both services import from `@omb/shared` — if a schema changes, every consumer fails to compile until updated. The TypeScript compiler enforces contracts across service boundaries. Types are inferred from schemas; no separate type definitions needed.

### No image data in Backend API

The Backend API has no S3 credentials and no image handling code. The Collector uploads directly to storage and passes only the resulting URL. This keeps the API stateless with respect to file data and eliminates a class of upload failure modes from the API path.

### Collector design

Each collector is a standalone deployable service backed by its own package and Docker image. Shared infrastructure — S3 upload, backend forwarding, base config validation — lives in `@omb/collector-core`. Platform-specific code lives in a dedicated package (e.g. `@omb/collector-whatsapp`).

There is no `COLLECTOR` env var. The image itself is the collector type. Adding a new messaging platform means creating a new package that depends on `@omb/collector-core`, with its own `Dockerfile` that produces an independent image.

Multiple collectors can run simultaneously as separate services.

### Swagger UI — development only

`@fastify/swagger` and `@fastify/swagger-ui` are registered at startup when `NODE_ENV !== 'production'`. In non-production environments the interactive API explorer is available at `/docs` (proxied directly via the dev nginx `location /docs/` block — no `/api/` prefix is needed because Swagger's static assets use absolute paths). The prod nginx config does not expose `/docs/`, and `NODE_ENV=production` must be set in the backend container to prevent the routes from being registered at all.

`@fastify/swagger` generates an OpenAPI spec from Zod schemas via `fastify-type-provider-zod`. Schemas in `@omb/shared` remain the single source of truth — the spec is derived, not hand-authored.

### Test-driven development (backend)

A route in `@omb/backend` is not considered done until: its Zod schema exists in `@omb/shared`, unit tests cover the business logic, and an integration test validates the full request/response cycle — happy path and error cases — against a real database via Testcontainers. The database is never mocked; mock/prod divergence has caused production failures before.

### API versioning

All public endpoints are prefixed with a version (`/v1/`, `/v2/`, etc.). A version is never modified in a breaking way — non-breaking additions (new optional fields, new endpoints) are allowed on an existing version, but breaking changes require a new version prefix. This keeps old clients working without forced upgrades.

### No ORM

SQL is written directly using `pg` (node-postgres). Queries are transparent, debuggable, and fully portable across any PostgreSQL host. Migrations are versioned `.sql` files in `db/migrations/` following Flyway naming convention (`V{n}__{description}.sql`). They are applied at deploy time by a dedicated Flyway Docker image built in CI.

---

## Identity model

All data is public. There is no login, no sessions, and no authenticated endpoints in V1.

Users are auto-created on their first beer log — no signup required. Every participant in a connected group gets a profile the moment they post a photo. User records can be deleted via the API.

---

## Tech stack

Treat these as decided unless there is a compelling reason to revisit:

| Concern            | Decision                                                                     |
| ------------------ | ---------------------------------------------------------------------------- |
| Runtime            | Node.js LTS (version in `.nvmrc`)                                            |
| Language           | TypeScript                                                                   |
| API framework      | Fastify                                                                      |
| Package manager    | pnpm workspaces                                                              |
| Database           | PostgreSQL — plain SQL, no ORM, `pg` driver                                  |
| DB migrations      | Flyway (Docker, `flyway/flyway:11-alpine`)                                   |
| Validation         | Zod (schemas in `@omb/shared`)                                               |
| API docs (dev)     | @fastify/swagger + @fastify/swagger-ui (env-gated; not active in production) |
| Logging            | Pino (structured JSON to stdout)                                             |
| HTTP client        | Native fetch (Node 18+)                                                      |
| Testing            | Vitest + Testcontainers (@testcontainers/postgresql)                         |
| WhatsApp Collector | WAHA (WhatsApp HTTP API) webhooks via Fastify (`@omb/collector-whatsapp`)    |
| Object storage     | S3-compatible (MinIO local, AWS S3 prod)                                     |
| Frontend framework | SvelteKit + `@sveltejs/adapter-node`                                         |
| Styling            | Tailwind CSS v4                                                              |
| Charts             | Chart.js via `svelte-chartjs`                                                |
| Reverse proxy      | Nginx                                                                        |
| SSL                | Let's Encrypt + Certbot sidecar                                              |
| CI/CD              | GitHub Actions                                                               |
| Container registry | GitHub Container Registry                                                    |
| IaC                | Terraform (AWS target)                                                       |
| Real-time          | Server-Sent Events                                                           |
