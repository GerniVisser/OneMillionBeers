# OneMillionBeers — Frontend Architecture

## Responsibility

`@omb/frontend` is the display layer only. All data comes from the Backend API via the `/api` prefix. What it does compute is presentation: ranks, badges, pace projections and "this week" figures are derived in the browser from API data.

---

## Architecture decisions

**SvelteKit + `@sveltejs/adapter-node`** — chosen for SSR by default, small bundle size (no virtual DOM runtime), and `adapter-node` which produces a standalone Node.js server that runs as a container behind nginx with no provider-specific deployment surface.

**SSR is non-negotiable for live data.** The global beer counter and feed are rendered server-side on first load. A static export would require client-side fetching for initial data, causing layout shift and losing SEO value on group pages.

---

## Pages

| Route            | Shows                                                              |
| ---------------- | ------------------------------------------------------------------ |
| `/`              | Counter, and Feed / Stats / Map tabs                               |
| `/groups`        | Recently visited groups and all groups (first 50)                  |
| `/groups/[slug]` | Group header, and Feed / Stats / Leaderboard tabs                  |
| `/users`         | Recently visited profiles, and search by phone number or beer name |
| `/users/[slug]`  | Profile with rank, and Feed / Stats tabs                           |
| `/join`          | Groups open to newcomers, each with a QR code and invite link      |
| `/health`        | Health check for the container, answered by the frontend itself    |

Tabs are local state, not routes, so a tab cannot be linked to.

"Recently visited" is kept in the browser's `localStorage` (`lib/recents.ts`), at most five of each. Nothing is sent to the server.

---

## Data fetching pattern

Initial data is loaded in SvelteKit `load` functions (`+page.ts`), through the typed helpers in `lib/api.ts`. Always pass the injected `fetch`, not `globalThis.fetch`, so requests work identically during SSR and client-side navigation. Components use the same helpers for paging and refreshes.

**Where `/api` goes** depends on who is asking:

| Request from       | Handled by                                                                     |
| ------------------ | ------------------------------------------------------------------------------ |
| Browser            | nginx, which strips `/api`. In development, the Vite proxy does the same       |
| Server, during SSR | `hooks.server.ts`, which rewrites it to `BACKEND_INTERNAL_URL` and skips nginx |

The hook also forwards the visitor's `X-Forwarded-For`. Without it the backend's rate limit would count all SSR traffic as one client.

### Essential and deferred data

A page waits only for what it needs to render: the profile, the first page of the feed, the headline stats. Chart data is returned from `load` as unawaited promises and filled in after the page is shown.

**Wrap every such promise in `deferred(promise, fallback)`** (`lib/deferred.ts`). A rejection that nobody has handled during SSR crashes the Node process, and component code runs too late to handle it. This has taken the frontend down before.

If essential data fails, the group and profile pages pass the API's status to `error()`, which renders `+error.svelte`.

---

## Real-time pattern

The root layout opens one `EventSource` for the whole app (`lib/sse.svelte.ts`). Pages react to three things it exposes:

| Function               | Use                                                                       |
| ---------------------- | ------------------------------------------------------------------------- |
| `getLastSseEvent()`    | The latest event. A burst can overwrite it, so treat it as a hint         |
| `getLiveReactions(id)` | The newest reactions for a beer, kept per beer so that a burst loses none |
| `getResyncCount()`     | Changes when the page returns after 30 seconds or more in the background  |

A page adds a new beer to its feed at once, then refetches its aggregates 1.5 seconds after the last event, so that a burst causes one refresh. On the home page, beers that arrive while the visitor is scrolled down are held behind a "new beers" pill.

`EventSource` reconnects by itself, but events missed meanwhile are not replayed. The resync covers that for a phone that was locked or an app that was switched. A connection lost while the page stays visible is not resynced.

Inside an effect that reads an event, wrap everything else in `untrack`. Otherwise other state changes re-run the effect with the same event and count it twice.

---

## Charts and map

Chart.js is used directly, without a Svelte wrapper. Each chart component imports it dynamically in the browser and registers only the parts it uses. Colours shared between charts are in `lib/chartTheme.ts`. The activity heatmap and weekday bars are plain markup.

The world map uses d3-geo and d3-zoom, with country shapes from `static/world-110m.json`. `lib/enums.ts` maps the numeric country codes in that file to the two-letter codes the API returns.

Activity days are UTC. Use the helpers in `lib/utils.ts` (`sumDays`, `lastSevenDays`, `sumThisMonth`), which count in UTC too. The "this week by day" charts are the exception: they start the week on the visitor's local Monday.

---

## Types

Import schemas and inferred types from `@omb/shared` via the workspace protocol. If a type is needed and the schema does not yet exist in `@omb/shared`, define it locally in `src/lib/` as a temporary bridge — but the schema must be added to `@omb/shared` before the route is considered done.

---

## Design

The design is mobile-first. Smooth navigation and controls on phones are the main focus. The user should never be confused about what to do next or what they are looking at. The style is fun and a little cartoonish, close to a social media feed, with engagement and statistics at the centre.

Theme colours and fonts are defined once, in `src/app.css`. Use those variables rather than new hex values. On phones the navigation is a bar at the bottom; from 768 px it is a sidebar.

---

## Unused components

Nothing imports `Footer`, `GroupSearch`, `LiveBadge`, `LoadMoreButton` or `StatCard`, and the home page imports `StatsStrip` without rendering it. They are leftovers from earlier designs.
