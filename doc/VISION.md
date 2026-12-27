# OneMillionBeers — Product Vision

---

## 1. Elevator Pitch

OneMillionBeers is a platform that sits invisibly behind WhatsApp groups. A bot joins the group, silently logs every beer photo posted, and surfaces the data on a public web dashboard. The goal: collectively reach one million beers across all groups worldwide — a verifiable, timestamped world record attempt. Users do nothing differently. The group carries on as normal. The platform does the rest.

---

## 2. The Problem

The One Million Beers challenge already exists as a grassroots WhatsApp phenomenon. People join a group, post a photo every time they drink a beer, and add one to a shared tally. The concept is solid. The tooling is not:

- Counting is manual and error-prone
- There are no persistent stats, streaks, or history
- Participants have no identity or profile beyond a phone number
- There is no shared mission connecting groups to each other

OneMillionBeers is the proper version. Same soul — casual, social, beer-forward — built on infrastructure that makes the data mean something.

---

## 3. How It Works

The user journey has three steps:

1. **Create or use an existing WhatsApp group** — add the OneMillionBeers bot number as a participant. That is the entire setup.
2. **Everyone sends beer photos as normal** — the bot logs each photo silently. No commands, no replies, no learning curve.
3. **Visit the website** — see the group's stats, the global counter, leaderboards, and individual profiles.

The WhatsApp group is the input. The web platform is where the data surfaces.

---

## 4. The Grand Challenge

A single global mission runs at all times:

> **One Million Beers** — a collective world record attempt, open to every group.

- Every beer logged in any OneMillionBeers group anywhere in the world counts toward the global tally
- The counter is live and public — anyone can watch it tick up in real time
- When the million is reached: a complete, timestamped log of every beer exists and can be submitted to Guinness World Records

This shared mission is the heartbeat of the platform. It makes logging a beer feel like it contributes to something beyond the group.

---

## 5. Key Features

This section describes what is live today. Planned items are listed at the end.

### Home (`onemillionbeers.co.za`)

- Live counter with progress toward 1,000,000 and a banner when a milestone is crossed
- **Feed:** beer photos from every group as they arrive, and the beer of the week, chosen by reactions
- **Stats:** a projected finish date at the current pace, activity over time, when the world drinks, top groups
- **Map:** beers by country, with a country leaderboard

### Group page (`/groups/[slug]`)

- **Feed:** every beer the group has logged
- **Stats:** pace toward the group's next milestone, totals, activity heatmap, time-of-day and monthly charts
- **Leaderboard:** everyone who has posted, ranked by beers logged

### Personal profile (`/users/[slug]`)

- **Feed:** every beer the person has logged
- **Stats:** totals, current and longest streak, favourite hour, activity over time
- Ranks and achievement badges earned by logging beers

### Joining and finding

- **Join page (`/join`):** groups that are open to newcomers, with a QR code and invite link for each
- **Groups (`/groups`)** and **profile search (`/users`)**, by phone number or beer name

### Beer logging

- Triggered entirely by posting a photo in a connected WhatsApp group
- No commands, no keywords, no confirmation messages from the bot
- Emoji reactions to a beer in WhatsApp show up on the site
- Deleting the WhatsApp message for everyone removes the beer

### Not built yet

- A global leaderboard of people on the site, and a weekly one
- Deleting your own beers or profile from the website
- A goal that a group sets for itself; milestones are fixed
- An admin interface. Opening a group for joining or hiding one is done in the database

---

## 6. Identity and Privacy

- People appear under a random beer-themed name, never their real name or phone number
- Phone numbers are never displayed and never stored; only a keyed hash is
- Anyone who already knows a number can use it to find that person's profile
- Photos, and everything else on the site, are public
- People can remove a beer by deleting its WhatsApp message for everyone

[`ARCHITECTURE.md`](ARCHITECTURE.md#identity-and-privacy) lists exactly what is stored.

---

## 7. Product Principles

1. **Zero friction** — A photo should be all it takes. The group carries on exactly as it would without the bot.
2. **Invisible infrastructure** — The bot does its job silently. The website is where the story gets told.
3. **Social at the core** — Stats and leaderboards exist to create banter and shared pride, not competition anxiety.
4. **Trust first** — Assume good faith
5. **Built to last** — Every beer logged now is a row in a database that exists when the record is broken.
6. **MVP first** — Ship the core loop. Add complexity only when a real problem at real scale demands it.
