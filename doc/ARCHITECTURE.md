# OneMillionBeers — Architecture

## System overview

```
WhatsApp <──> [ WAHA ] ──webhook──> [ Collector ] ──photo──> S3 ──> CloudFront ──> Browser
                                          │
                                     HTTP (metadata + photo URL)
                                          ▼
Browser ──HTTPS──> [ nginx ] ──/api/──> [ Backend API ] ──> PostgreSQL
                       │                  ▲
                       └──/──> [ SvelteKit frontend ]
                                (server-side rendering)
```

Everything inside brackets is a container on one host. See [`INFRA.md`](INFRA.md) for where it runs.

---

## Service responsibilities

| Service             | Owns                                                                                 | Does NOT own                                             |
| ------------------- | ------------------------------------------------------------------------------------ | -------------------------------------------------------- |
| **WAHA**            | The WhatsApp connection and paired numbers (third-party image)                       | Anything about beers                                     |
| **Collector**       | Turning platform events into beers, photo upload and deletion, group metadata sync   | Business logic, database, the state of WhatsApp sessions |
| **Backend API**     | All business logic, database reads/writes, REST API, SSE stream                      | Image data: photos arrive as a URL only                  |
| **Frontend**        | Display layer, SSR rendering, real-time UI updates                                   | Business logic: all data comes from the API              |
| **Gateway (nginx)** | TLS termination, routing `/api/*` to backend and `/` to frontend, blocking internals | Any application logic                                    |

WAHA and the collector have no public interface. Operators reach WAHA's dashboard over a private network.

---

## Data flow: a beer

1. Someone posts a photo in a WhatsApp group that one of our numbers is in
2. WAHA receives it and posts a webhook to the collector
3. The collector filters out everything but JPEG photos in groups, downloads the photo from WAHA and uploads it to object storage
4. The collector POSTs the metadata (group id, message id, sender, timestamp, photo URL) to `POST /v1/internal/beer-log`
5. The backend validates it, hashes the sender and group ids, and looks up or creates the user and the group
6. The backend inserts the beer, unless that message was already logged or has been deleted
7. The backend broadcasts the new count and beer to all connected SSE clients

Deleting the WhatsApp message for everyone removes the beer and its photo. Emoji reactions to a beer are stored too; reactions to anything else are dropped. [`COLLECTOR.md`](COLLECTOR.md) covers filtering, deduplication, retries and identity resolution in detail.

---

## Data model

The schema is the sum of the migrations in `db/migrations/`.

| Table                  | Holds                                                                                                                                                                 |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `groups`               | A messaging group: name, slug, avatar, invite code and [flags](#group-flags). Identified by `source_group_id`, a [keyed hash](#identity-hashing) of the platform's id |
| `users`                | Someone who has logged or reacted to a beer. See [Identity and privacy](#identity-and-privacy)                                                                        |
| `beer_logs`            | One beer photo, belonging to one user and one group. `logged_at` is when the message was sent, `created_at` when the row was inserted                                 |
| `beer_log_reactions`   | One user's emoji on one beer. A new reaction replaces the old; a removed one stays as a null emoji. Deleted with its beer                                             |
| `beer_log_revocations` | Deleted messages, so a photo that arrives after its own deletion is refused                                                                                           |
| `pseudo_name_pool`     | Unclaimed [pseudo-names](PSEUDO_NAMES.md)                                                                                                                             |

Beers are unique per `(group_id, source_message_id)`, because a WhatsApp message id is only unique within its chat.

### Group flags

There is no admin interface. These columns on `groups` are set by hand with SQL, and all default to false:

| Flag       | Effect when true                                                                                                          |
| ---------- | ------------------------------------------------------------------------------------------------------------------------- |
| `favorite` | Listed first on the Groups page                                                                                           |
| `joinable` | Shown on the Join page, with its WhatsApp invite link public                                                              |
| `hidden`   | Not listed and has no page. **Its beers still count globally and still appear, with the group's name, in global feeds**   |
| `disabled` | As hidden, and its beers are left out of every global and personal total, feed and leaderboard. New ones are still stored |

`users` has similar `active` and `public` columns, but nothing reads them: setting `public` to false does not hide anyone.

---

## API

All endpoints are prefixed `/v1/`. See [`API.md`](API.md) for the full list and its behaviour, and `packages/shared/src/` for the shapes.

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

The set of connected clients is held in the backend's memory. That is fine for the single instance we run; a second instance would need a shared channel, such as Postgres `LISTEN/NOTIFY`, or its clients would miss events.

### Provider-agnostic object storage

Uploads and deletes use the S3 API, and the provider is set entirely by environment variables, so moving between AWS S3, Cloudflare R2 and MinIO is a config change. The one provider-specific piece is optional: when a CloudFront distribution is configured, the collector also invalidates deleted photos there.

Photo URLs are stored whole in the database. Older rows point straight at S3 and newer ones at the CDN, so both must keep working.

### Identity hashing

Phone numbers are never stored. At ingestion the backend replaces the sender's platform id with `HMAC-SHA256(IDENTITY_HASH_KEY, SHA-256(id))` (`lib/identity.ts`) and keeps only that and the country code. The collector discards the number after forwarding, apart from an in-memory LID-to-phone map used for reactions.

- **Why keyed.** There are few enough phone numbers to hash them all, so a plain SHA-256 can be reversed by trying each one. That search needs the key, which lives in SSM and never in the database, so a leaked database or backup does not reveal numbers.
- **Phone search** hashes the number being searched and compares hashes.
- **Group ids are hashed too.** Old-style WhatsApp group ids start with the creator's phone number. For the same reason a group id is never used in a public name, slug or storage key.
- **The key is permanent.** Changing or losing it disconnects every existing user and group from their history.

Rows from before v0.7.29 are converted, and their stored phone numbers erased, when the backend starts (`db/secure-identities.ts`). The `phone_number` column still exists but nothing writes it; it is due to be dropped in a later migration.

### Schema-first contract

Zod schemas in `@omb/shared` are defined before routes are built. The services import from `@omb/shared` — if a schema changes, every consumer fails to compile until updated. The TypeScript compiler enforces contracts across service boundaries. Types are inferred from schemas; no separate type definitions needed.

### No image data in Backend API

The Backend API has no S3 credentials and no image handling code. The Collector uploads directly to storage and passes only the resulting URL. This keeps the API stateless with respect to file data and eliminates a class of upload failure modes from the API path.

### Collector design

Each collector is a standalone deployable service backed by its own package and Docker image. Shared infrastructure — S3 upload, backend forwarding, base config validation — lives in `@omb/collector-core`. Platform-specific code lives in a dedicated package (e.g. `@omb/collector-whatsapp`).

There is no `COLLECTOR` env var. The image itself is the collector type. Adding a new messaging platform means creating a new package that depends on `@omb/collector-core`, with its own `Dockerfile` that produces an independent image.

Multiple collectors can run simultaneously as separate services. WhatsApp is the only one today.

### Swagger UI — development only

`@fastify/swagger` and `@fastify/swagger-ui` are registered when `NODE_ENV` is not `production`, and serve an API explorer at `/docs`. The production nginx config does not expose it either.

It currently lists paths only. Routes validate with Zod inside their handlers rather than declaring schemas to Fastify, so no request or response shapes reach the generated spec. `fastify-type-provider-zod` is installed for this but not wired in.

### Test-driven development (backend)

A route in `@omb/backend` is not considered done until: its Zod schema exists in `@omb/shared`, unit tests cover the business logic, and an integration test validates the full request/response cycle — happy path and error cases — against a real database via Testcontainers. The database is never mocked; mock/prod divergence has caused production failures before.

### API versioning

All public endpoints are prefixed with a version (`/v1/`, `/v2/`, etc.). A version is never modified in a breaking way — non-breaking additions (new optional fields, new endpoints) are allowed on an existing version, but breaking changes require a new version prefix. This keeps old clients working without forced upgrades.

### No ORM

SQL is written directly using `pg` (node-postgres). Queries are transparent, debuggable, and fully portable across any PostgreSQL host. Migrations are versioned `.sql` files in `db/migrations/` following Flyway naming convention (`V{n}__{description}.sql`). They are applied at deploy time by a dedicated Flyway Docker image built in the deploy workflow.

---

## Identity and privacy

All data on the site is public. There is no login, no sessions, and no authenticated endpoint apart from the internal ones.

Users are created automatically on their first beer or first reaction; there is no signup. Publicly they are shown by a random [pseudo-name](PSEUDO_NAMES.md) and a country flag.

**What is stored about a person** (`users`):

| Column          | Contents                                                     | Public |
| --------------- | ------------------------------------------------------------ | ------ |
| `identity_hash` | [Keyed hash](#identity-hashing) of the phone number          | No     |
| `push_name`     | The person's WhatsApp display name                           | No     |
| `country_code`  | Derived from the phone number                                | Yes    |
| `pseudo_name`   | Assigned by the database                                     | Yes    |
| `display_name`  | Would replace the pseudo-name. Nothing sets it in production | Yes    |

Things to know before making any promise about privacy:

- **Phone search links a number to a profile.** Anyone who knows someone's number can find their pseudo-name and see their beers. That is the feature.
- **Logs leave phone numbers out.** The backend and nginx log URLs without query strings, and the collector masks numbers (`mask-phones.ts`). One gap remains: nginx's error log, whose format is fixed, records the full URL of a phone search that fails to reach the backend. It expires after 14 days.
- **WAHA is not covered.** It is the WhatsApp client, and keeps its own session data and logs.
- **Photos are public** to anyone with the URL.
- **There is no way to delete a user or their data** through the site or the API. A person can remove a beer by deleting its WhatsApp message for everyone; anything more is manual SQL.

---

## Tech stack

Treat these as decided unless there is a compelling reason to revisit:

| Concern            | Decision                                                                      |
| ------------------ | ----------------------------------------------------------------------------- |
| Runtime            | Node.js LTS (version in `.nvmrc`)                                             |
| Language           | TypeScript                                                                    |
| API framework      | Fastify                                                                       |
| Package manager    | pnpm workspaces                                                               |
| Database           | PostgreSQL — plain SQL, no ORM, `pg` driver                                   |
| DB migrations      | Flyway (Docker, `flyway/flyway:11-alpine`)                                    |
| Validation         | Zod (schemas in `@omb/shared`)                                                |
| API docs (dev)     | @fastify/swagger + @fastify/swagger-ui (env-gated; not active in production)  |
| Logging            | Pino (structured JSON to stdout)                                              |
| HTTP client        | Native fetch (Node 18+)                                                       |
| Testing            | Vitest + Testcontainers (@testcontainers/postgresql)                          |
| WhatsApp           | WAHA (WhatsApp HTTP API), NOWEB engine, webhooks to `@omb/collector-whatsapp` |
| Object storage     | S3-compatible (MinIO local, AWS S3 prod)                                      |
| Photo CDN          | CloudFront (optional)                                                         |
| Frontend framework | SvelteKit + `@sveltejs/adapter-node`                                          |
| Styling            | Tailwind CSS v4                                                               |
| Charts and map     | Chart.js; d3-geo and TopoJSON for the world map                               |
| Reverse proxy      | Nginx                                                                         |
| SSL                | Let's Encrypt, Certbot run from cron                                          |
| CI/CD              | GitHub Actions                                                                |
| Container registry | GitHub Container Registry                                                     |
| IaC                | Terraform (AWS target)                                                        |
| Real-time          | Server-Sent Events                                                            |
| Monitoring         | CloudWatch logs and alarms, emailed through SNS                               |
| Operator access    | Tailscale (WAHA dashboard), SSM Session Manager (shell, database)             |
