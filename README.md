# Connect Four Stats API

REST API with **ELO ratings, ranks, leaderboard, match history and player statistics** for
[Connect Four Online](https://github.com/UrbanLegend07/kirkuchelka) (folder `connect-four`), the game of our partner pair.
The game server reports every finished match here and asks for ratings; we send it **signed webhooks**
when a player's rank changes or the leaderboard has a new leader.

**Added value over the raw match results** — our own business logic:

- **ELO** with K = 40 for a player's first 10 rated games, then 20; **ranks** BRONZE / SILVER / GOLD / DIAMOND.
- **Deduplication** of results by `matchId` (the game server re-sends after timeouts) — ELO is never counted twice.
- **Anti-farming**: when the same two players already played 5 matches within 60 minutes, further matches are stored but unrated.
- **Statistics**: wins, losses, draws, winrate, current and longest win streak, peak rating; **leaderboard** with positions,
  filter by rank, sort by rating / winrate / wins.
- **Webhook delivery as a state machine** `PENDING → DELIVERED | RETRYING → FAILED`, persisted queue with retries,
  URL verification on subscribe, delivery history.

## Running

Requires **Node.js 18.17+**. No database server and no native compilation: data is stored in a JSON file (`data/db.json`).

```bash
npm install
cp .env.example .env        # Windows: copy .env.example .env
npm start                   # http://localhost:4000
npm test                    # unit + integration tests
```

`.env.example` contains development values that match the game server's local setup. `npm start` refuses to start
without `API_KEYS` and `WEBHOOK_SECRET`. Check it runs: `GET http://localhost:4000/health` (no API key needed).

`npm run dev` restarts the server on every code change (`node --watch`).

### Configuration (`.env`)

| variable | default | meaning |
|---|---|---|
| `PORT` | `4000` | port of the API |
| `API_KEYS` | — (**required**) | accepted `X-API-Key` values, comma separated |
| `WEBHOOK_SECRET` | — (**required**) | shared HMAC secret for webhooks (= `STATS_WEBHOOK_SECRET` of the game server) |
| `DATA_FILE` | `./data/db.json` | where the data is saved |
| `RATE_LIMIT_PER_MINUTE` | `120` | requests per minute per API key, then `429` + `Retry-After` |
| `ANTI_FARMING_MAX_MATCHES` / `ANTI_FARMING_WINDOW_MINUTES` | `5` / `60` | anti-farming limit |
| `WEBHOOK_TIMEOUT_MS` | `3000` | timeout of one webhook attempt |
| `WEBHOOK_VERIFICATION_TIMEOUT_MS` | `1500` | timeout of the test event when subscribing (the game server waits 2.5 s) |
| `DELIVERY_HISTORY_LIMIT` | `1000` | finished webhook deliveries kept in the history |

## Connecting to the game server

**On one computer** (development values from both `.env.example` files):

1. Here: `npm start` → `http://localhost:4000`.
2. In `connect-four`: `.env` with
   ```
   STATS_API_URL=http://localhost:4000
   STATS_API_KEY=dev-api-key
   STATS_WEBHOOK_SECRET=dev-webhook-secret
   PUBLIC_WEBHOOK_URL=http://localhost:3000/webhooks/stats
   ```
   then `npm start`. Their log shows `[webhook] subscribed at the partner`, ours `[subscriptions] sub_… registered`.
3. Check the contract from their side: `npm run check:partner -- --write` (all ✓).
4. Open `http://localhost:3000` in two browser windows and play — our log shows the match and the webhooks.

**On two computers (demo):** agree on new values (API key, a 32+ character secret), use the IP addresses instead of
`localhost` (`STATS_API_URL=http://<our IP>:4000`, `PUBLIC_WEBHOOK_URL=http://<their IP>:3000/webhooks/stats`)
and allow ports 4000 / 3000 in the firewall. Details and a full test plan (including outages):
[docs/partner-contract.md](docs/partner-contract.md), sections 6 and 7.

**Without the game server:** `npm run mock:game` simulates it — subscribes, receives and verifies webhooks, and sends
a series of matches including a duplicate and an invalid one.

## API overview

Every endpoint except `/health` needs the header `X-API-Key`. Errors are always `{ "error": "CODE", "message": "..." }`.
Lists are paginated: `?page=1&limit=20` → `{ "items": [...], "page": 1, "limit": 20, "total": 57 }`.

| endpoint | purpose |
|---|---|
| `GET /players/{playerId}/rating` | rating + rank (**contract**; `404 PLAYER_NOT_FOUND` for an unknown player) |
| `POST /matches` | record a finished match (**contract**): `201` new, `200` + `duplicate` for a repeated `matchId`, `400` invalid |
| `POST /subscriptions` | register a webhook URL (**contract**), verified with a signed test event |
| `GET /subscriptions`, `DELETE /subscriptions/{id}` | list, unsubscribe |
| `GET /players/{playerId}` | profile: rating, rank, position, statistics |
| `GET /players/{playerId}/matches?result=WIN\|LOSS\|DRAW` | match history, newest first |
| `GET /matches/{matchId}` | one stored match |
| `GET /leaderboard?rank=GOLD&sort=rating\|winrate\|wins` | leaderboard with positions |
| `GET /webhooks/deliveries?status=FAILED` | history of webhook deliveries |
| `POST /webhooks/deliveries/{id}/retry` | send a FAILED delivery again |
| `GET /health` | status, uptime, waiting webhooks (no API key) |

Example:

```bash
curl -H "X-API-Key: dev-api-key" -H "Content-Type: application/json" -X POST http://localhost:4000/matches \
  -d '{"matchId":"m_1","playerA":"richard","playerB":"lukas","result":"A_WIN","endedAt":"2026-12-01T14:20:00.000Z"}'
# → 201 {"matchId":"m_1","ratings":{"richard":1020,"lukas":980},"ratingChanges":{"richard":20,"lukas":-20},"rated":true}
```

## Interface documentation

- [docs/openapi.yaml](docs/openapi.yaml) — **OpenAPI 3.1**: all endpoints, schemas, examples, error answers, and the
  outgoing webhooks (open in https://editor.swagger.io)
- [docs/webhooks.md](docs/webhooks.md) — events, envelope, signature with code and a test vector, retry policy,
  delivery state machine, answers of the subscriber, delivery history
- [docs/partner-contract.md](docs/partner-contract.md) — **contract with the game server**; sections 1–8 are identical
  to `connect-four/docs/partner-api.md` in the partner repository

## Error handling and availability

- **Validation of every input** (body, path, query: `page ≥ 1`, `1 ≤ limit ≤ 100`, enums, ISO dates, …);
  a `400` lists all problems at once. Broken JSON → `400`, a body over 32 kB → `413`.
- **Game server down** → our API is not affected: webhooks wait in a saved queue and are retried after
  1 s, 5 s, 30 s and 2 min, then `FAILED` (visible in `GET /webhooks/deliveries`, can be retried by hand).
  After a restart of our API the queue continues.
- **Our API down** → the game server keeps results in its outbox and sends them again; thanks to deduplication
  by `matchId` nothing is counted twice.
- Webhooks are sent **after** the HTTP answer, so `POST /matches` answers in milliseconds.
- The data file is written atomically (temporary file + rename); a broken file is moved aside, not overwritten.

## Project structure

```
src/
  index.js, app.js, config.js, errors.js
  routes/        players, matches, leaderboard, subscriptions, deliveries, health  (HTTP only)
  services/      eloService, rankService, antiFarmingService, statsService, leaderboardService,
                 matchService (recording a match), playerService (read side), pagination
  webhooks/      events, signature, sender, deliveryStateMachine, dispatcher (queue + retry), subscriptionService
  middleware/    apiKey, rateLimit, validation, errorHandler
  storage/       jsonFileStore (atomic JSON file), database (collections + indexes)
dev/             mock-game-server.js (stand-in of the game server)
docs/            openapi.yaml, webhooks.md, partner-contract.md
test/            services/, webhooks/, api/ (node:test)
```

Routes only translate HTTP to service calls; business rules live in `services/` as mostly pure functions
(easy to test and to extend when new requirements come); everything that touches the disk is in `storage/`.

## Tests

`npm test` — ELO, ranks, deduplication, anti-farming, statistics and leaderboard, webhook signature (including the
shared test vector), delivery state machine and retries, validation, pagination, and integration tests of the
whole API over HTTP (webhooks really sent to the mock game server, rate limit, restart with the data file).
