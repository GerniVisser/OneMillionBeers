# OneMillionBeers — Collector

How activity in a WhatsApp group becomes data. The code is in `packages/collector-whatsapp`, with the platform-neutral parts in `packages/collector-core`.

## The pieces

**WAHA** (WhatsApp HTTP API) is a third-party container that holds the WhatsApp connection. Numbers are paired in its dashboard, one _session_ per number. It posts every session's events to one global webhook, configured by `WHATSAPP_HOOK_*` in the compose files.

**The collector** serves that webhook (`POST /webhook`) and calls WAHA's API for media and group details. It has no database, and it never creates, starts or repairs a session. It keeps no list of sessions either: it asks WAHA. So every number paired in WAHA is a beer source.

| File                 | Role                                                           |
| -------------------- | -------------------------------------------------------------- |
| `server.ts`          | Webhook and `/health` endpoints                                |
| `webhook.ts`         | Handles each event type                                        |
| `waha-client.ts`     | Calls to WAHA's API                                            |
| `group-sync.ts`      | Keeps group names, avatars and invite codes current            |
| `lid-resolver.ts`    | Maps WhatsApp's LIDs to phone numbers                          |
| `mask-phones.ts`     | Keeps phone numbers out of the logs                            |
| `session-monitor.ts` | Logs sessions that need attention                              |
| `collector-core/src` | Upload and delete photos, invalidate the CDN, call the backend |

Settings and their defaults are in the two `config.ts` files.

## Events

| Event              | What happens                                              |
| ------------------ | --------------------------------------------------------- |
| `message`          | A photo in a group becomes a beer                         |
| `message.reaction` | A reaction to a beer is stored                            |
| `message.revoked`  | "Delete for everyone": the beer and its photo are removed |
| `group.v2.join`    | A number was added to a group: sync its details now       |
| `session.status`   | Logged; see [Session monitoring](#session-monitoring)     |

### A photo becomes a beer

1. Ignore anything that is not in a group, or has no media.
2. Ignore anything that is not `image/jpeg`. WhatsApp re-encodes every photo as JPEG; stickers are WebP.
3. Ignore the HD copy. An HD photo arrives as two messages, and the standard-quality one is the beer.
4. Download the photo from WAHA (20 MB limit).
5. Upload it to `photos/<hash>.jpg`, a hash of the group and message id. Photo URLs are public, and a raw group id can contain a phone number.
6. Send the metadata to the backend.
7. If the backend answers `revoked`, delete the uploaded photo again.

There is no check that the picture shows a beer. Every photo counts.

### Deduplication

A beer is identified by its group and message id. Several of our numbers can be in one group, and WAHA can deliver an event more than once; every copy yields the same key and the same storage object, so only one beer is logged. On `duplicate` the photo is deliberately left alone, because the logged beer uses it.

The message id comes from `_data.key.id`. WAHA's own `payload.id` includes the receiving number, so it differs between our numbers.

The same picture posted in two messages counts as two beers. The backend stores a hash of each photo but no longer enforces uniqueness on it (dropped in migration `V18`).

### Deletions

The backend records every deletion, even of a message it has never seen, in `beer_log_revocations`. If the deletion arrives before the photo does, the photo is refused when it lands. A database lock per message stops the two from racing.

If deleting the photo file fails, the beer is still gone but the file stays in storage. That is logged and not retried.

### Senders and LIDs

WhatsApp increasingly names people by LID, a device-linked id that is not a phone number. Photos carry the phone number alongside it. Reactions do not, so `lid-resolver.ts` remembers the pairs seen on messages and otherwise asks WAHA for the group's participant list, at most once every 10 minutes per group. A reactor who still cannot be mapped is dropped. The map is in memory and starts empty after a restart.

## Retries

The webhook answers 200 only once an event is dealt with. If WAHA's media endpoint, storage or the backend is failing, it answers 503 and WAHA delivers the event again, backing off over about 17 minutes. Failures that would repeat, such as an expired file, are logged and dropped. An outage longer than the retry window loses the beers posted during it.

WAHA keeps downloaded media for 30 minutes (`WHATSAPP_FILES_LIFETIME`) so that it outlives the retries. Keep it that way if you change either.

## Group sync

On startup, every 30 minutes, and when a number joins a group, the collector sends each group's name, avatar and invite code to the backend. Each group is synced once, through the first working number that sees it.

Names are not looked up per message, because WAHA's lookup fetches every group and quickly hits WhatsApp's rate limit. A beer therefore carries the placeholder name "WhatsApp group", which the backend uses only if it has never seen the group.

> A group's slug is set when the group is first stored and never changes. If a photo arrives before the first sync, the slug comes from the placeholder (`whatsapp-group`, with a suffix if taken) and stays that way after the real name arrives. Renaming a WhatsApp group does not change its URL.

Avatars are stored under a hash of the image, so a new picture gets a new URL. Replaced ones are not deleted from storage.

## Phone numbers

The collector sees raw phone numbers and passes them to the backend, which [hashes them](ARCHITECTURE.md#identity-hashing). It must not leak them:

- **Logs.** String fields are masked by `mask-phones.ts`, which recognises WhatsApp ids. It does not look inside nested objects or message text, so never log a whole payload or a bare number.
- **Public values.** Names, slugs and storage keys must never contain a group id.

## Session monitoring

Every minute, and on each status event, the collector logs any session that is `FAILED` or `SCAN_QR_CODE`. It takes no action. An alarm fires after 15 minutes, and the operator fixes the session in the [WAHA dashboard](INFRA.md#waha-dashboard-operator).

## Log messages that alarms depend on

CloudWatch matches these texts literally (`infra/alerts.tf`). Changing one silently disables its alarm:

- `Starting WhatsApp collector`
- `Beer log forwarded`
- `Failed to forward beer log`
- `Backend rejected beer log`
- `Failed to upload photo — discarding`
- `Failed to download media — discarding`
- `WhatsApp session requires attention`

Despite the word "discarding", an upload failure or a failed download is usually retried. See [Retries](#retries).

## Adding another platform

Create a package that depends on `@omb/collector-core`, with its own entry point and Dockerfile. It needs to upload photos with `uploadPhoto`, send beers with `forwardBeerLog`, and prefix its sender and group ids to keep platforms apart; WhatsApp uses `wa:`. The backend is mostly platform-neutral, but it reads the country from any sender id that looks like a phone number, and phone search only finds `wa:` senders. The new service also needs adding to `docker-compose.yml` and `deploy.yml`.
