# OneMillionBeers — API Reference

Request and response shapes are the Zod schemas in `packages/shared/src/`; this document does not repeat them. It lists what exists and the behaviour a schema cannot express. Routes live in `packages/backend/src/routes/`, the SQL behind them in `packages/backend/src/db/queries.ts`.

## Conventions

- **Base path.** The backend serves `/v1/...`. From the browser it is `/api/v1/...`; nginx (or Vite, in development) strips `/api`.
- **No authentication** on public endpoints. All of them are `GET`. The internal endpoints need a bearer token.
- **Identifiers.** `:groupId` and `:userId` in paths are **slugs**, not UUIDs.
- **Pagination.** `limit` (1–100, default 20) and `offset` (default 0). Responses carry `items`, `total`, `limit`, `offset`.
- **Errors.** `{ "error": "..." }` with 400 for invalid input and 404 for an unknown slug. Internal endpoints add `issues`, the Zod details, to a 400.
- **Rate limits.** 100 requests a minute per client IP, and 10 a minute for opening the stream. Internal endpoints are exempt. Limits are held in memory, so they reset when the backend restarts.
- **Time.** Days, months, hours and streaks are all UTC, not the drinker's local time.

## Global

| Endpoint                          | Returns                                                                                  |
| --------------------------------- | ---------------------------------------------------------------------------------------- |
| `GET /v1/global/count`            | Total beers                                                                              |
| `GET /v1/global/feed`             | Beers, newest first. Paginated                                                           |
| `GET /v1/global/beer-of-the-week` | The beer from the last 7 days with the most reactions, newest wins a tie. `null` if none |
| `GET /v1/global/highlights`       | The top 5 groups by beers                                                                |
| `GET /v1/global/leaderboard`      | The top 10 users, all time. Not used by the frontend at present                          |
| `GET /v1/global/stats`            | Totals, active members and groups, days active, average per active day, peak day         |
| `GET /v1/global/activity`         | Beers per day over the last 365 days. Days without beers are omitted                     |
| `GET /v1/global/hourly`           | Beers per hour of day, always 24 buckets                                                 |
| `GET /v1/global/monthly`          | Beers per month, all time                                                                |
| `GET /v1/global/countries`        | Beers and users per country. The country comes from the phone number's prefix            |
| `GET /v1/global/stream`           | Live events (SSE). See [Live stream](#live-stream)                                       |

## Groups

| Endpoint                              | Returns                                                                      |
| ------------------------------------- | ---------------------------------------------------------------------------- |
| `GET /v1/groups`                      | Groups, favourites first and then by name. Paginated; `search` matches names |
| `GET /v1/groups/:groupId`             | Group profile and total beers. Never includes the platform's group id        |
| `GET /v1/groups/:groupId/invite-code` | The WhatsApp invite link. 404 unless the group is joinable and has a code    |
| `GET /v1/groups/:groupId/feed`        | The group's beers, newest first. Paginated                                   |
| `GET /v1/groups/:groupId/leaderboard` | Everyone who has posted, ranked. Paginated                                   |
| `GET /v1/groups/:groupId/stats`       | Totals, active members, days active, average per active day, peak day        |
| `GET /v1/groups/:groupId/activity`    | Beers per day over the last 182 days                                         |
| `GET /v1/groups/:groupId/hourly`      | Beers per hour of day                                                        |
| `GET /v1/groups/:groupId/monthly`     | Beers per month                                                              |

Leaderboard ranks are group-wide on every page, and tied users share a rank. A rank can move between two page requests, so clients drop repeats by user id.

Which groups appear is controlled by [flags on the group](ARCHITECTURE.md#group-flags).

## Users

| Endpoint                         | Returns                                                           |
| -------------------------------- | ----------------------------------------------------------------- |
| `GET /v1/users/search?q=&limit=` | Up to 5 users (default 3). `q` is 4–100 characters                |
| `GET /v1/users/:userId`          | Public profile. Never includes the identity hash or the push name |
| `GET /v1/users/:userId/stats`    | Totals, this month, this year, streaks, favourite hour            |
| `GET /v1/users/:userId/feed`     | The user's beers, newest first. Paginated                         |
| `GET /v1/users/:userId/activity` | Beers per day over the last 182 days                              |
| `GET /v1/users/:userId/hourly`   | Beers per hour of day                                             |
| `GET /v1/users/:userId/monthly`  | Beers per month                                                   |

**Search** has two modes. A `q` that starts with `+` or `00` and is a valid phone number is an exact phone lookup, done by [comparing hashes](ARCHITECTURE.md#identity-hashing). Anything else, bare digits included, is a fuzzy match on the pseudo-name.

**Streaks** count consecutive days with at least one beer. The current streak survives until a full day is missed. **Favourite hour** is `null` until a user has 5 beers.

## Live stream

`GET /v1/global/stream` is a Server-Sent Events stream. Each message is a JSON object, told apart by `type` (`SseEventSchema`):

| `type`      | Sent when                                         | Carries                               |
| ----------- | ------------------------------------------------- | ------------------------------------- |
| `count`     | On connect, and whenever a beer is logged         | New total and the latest beer, if any |
| `remove`    | A beer's WhatsApp message is deleted              | Beer id and new total                 |
| `reactions` | A reaction to a beer is added, changed or removed | Beer id and its full reaction summary |

There is no replay: a client that was disconnected must refetch. Because `latestBeer` is the newest by message time, a delayed beer raises the count without being the one shown.

## Internal

Called only by a collector, over the Docker network, with `Authorization: Bearer $INTERNAL_API_TOKEN`. nginx answers 404 for these paths. See [Internal API protection](ARCHITECTURE.md#internal-api-protection).

| Endpoint                                                                  | Purpose                                                 |
| ------------------------------------------------------------------------- | ------------------------------------------------------- |
| `POST /v1/internal/beer-log`                                              | Log a beer                                              |
| `POST /v1/internal/beer-log/reaction`                                     | Add, change or remove (`emoji: null`) a reaction        |
| `DELETE /v1/internal/beer-log/by-message/:sourceMessageId?sourceGroupId=` | Remove the beer behind a deleted message                |
| `PUT /v1/internal/groups/:sourceGroupId`                                  | Create or update a group's name, avatar and invite code |

All four are safe to repeat, which is what lets WAHA redeliver events:

- **Log** answers 201 with an `outcome`: `created`, `duplicate` (that message is already logged) or `revoked` (the message was deleted, so it was not logged).
- **Reaction** answers `stored`, or `not-a-beer` when the message is not a logged beer. An older reaction never overwrites a newer one.
- **Delete** answers 200 whether or not there was a beer, and returns `photoUrl` when there was, so the collector can delete the file.
- **Group sync** answers 204. A null avatar or invite code keeps the stored one.

## Other

- `GET /health` returns `{ "status": "ok" }`. It does not check the database. The frontend has its own at the same path; from outside they are `/api/health` and `/health`.
- `/docs` serves Swagger UI when `NODE_ENV` is not `production`. The routes do not register their schemas with Fastify, so it lists paths without request or response shapes.
