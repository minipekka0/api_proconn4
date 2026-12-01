# Partner contract — Stats API ⇄ Connect Four

Contract between **this stats API** and the **Connect Four game server** of the partner pair
(<https://github.com/UrbanLegend07/kirkuchelka>, folder `connect-four`).
**Sections 1–8 are identical in both repositories** — here `docs/partner-contract.md`, there `docs/partner-api.md`.
Change them only together.

| in this repository | |
|---|---|
| Implementation | [`src/routes/`](../src/routes/), [`src/services/matchService.js`](../src/services/matchService.js), [`src/webhooks/`](../src/webhooks/) |
| All endpoints (OpenAPI) | [`openapi.yaml`](./openapi.yaml) |
| Webhooks in detail | [`webhooks.md`](./webhooks.md) |
| Stand-in of the game server for development | [`dev/mock-game-server.js`](../dev/mock-game-server.js) (`npm run mock:game`) |

| | |
|---|---|
| Version | **1.0-rc2** — implemented on both sides and tested together (real game server ⇄ stats API). After all four confirm, change to `1.0 (agreed on <date>)` in BOTH repositories. |
| Game server (Connect Four) | calls the stats API, receives webhooks on `POST /webhooks/stats` |
| Stats API | REST API with ELO, ranks, leaderboard and history; sends webhooks |

---

## 1. Who calls whom

```
 Game server (Connect Four)                         Stats API
   | -- GET  /players/{playerId}/rating ---------------> |   on login and when joining the queue
   | -- POST /matches -------------------------------->  |   after every finished match (via outbox)
   | -- POST /subscriptions (on every start) ---------> |   "send your webhooks to this URL"
   | <-- POST /subscriptions → signed test event ------ |   subscription.test, before the subscription is created
   | <-- POST /webhooks/stats (signed webhook) -------- |   rank changed, new leader
```

## 2. Common rules

| | |
|---|---|
| Format | JSON, UTF-8, header `Content-Type: application/json` |
| Authentication (game server → stats API) | header `X-API-Key: <key>`; missing or wrong key → `401 { "error": "INVALID_API_KEY", ... }` |
| Authentication (stats API → game server) | HMAC-SHA256 signature of the webhook (section 5) |
| `playerId` | player name in lowercase, `[a-z0-9_-]{3,20}` (e.g. `richard`) |
| Time | ISO 8601 in UTC, e.g. `2026-12-01T14:20:00.000Z`. The clocks of both computers may differ by at most 5 min (webhooks: 300 s). |
| Timeout of the game server | 2.5 s per request — the stats API answers first and sends webhooks only afterwards |
| Rate limit | 120 requests per minute per API key → `429 { "error": "RATE_LIMITED", ... }` + header `Retry-After: <s>` |
| Secrets | API key and webhook secret are exchanged privately and live only in `.env` — **never in a repository** |

Every error answer of the stats API has one format:

```json
{ "error": "VALIDATION_ERROR", "message": "\"result\" must be one of A_WIN, B_WIN, DRAW." }
```

## 3. Endpoints of the stats API used by the game server

### `GET /players/{playerId}/rating`

```json
200 { "playerId": "richard", "rating": 1032, "rank": "SILVER" }
404 { "error": "PLAYER_NOT_FOUND", "message": "Unknown player." }
```
404 means a new player — the game server uses the default rating **1000**.

### `POST /matches`

Request (fields marked * are required):

```jsonc
{
  "matchId": "m_8f3a12bc",               // * unique, used for deduplication
  "playerA": "richard",                  // * the player who moved first (RED)
  "playerB": "lukas",                    // *
  "result": "A_WIN",                     // * A_WIN | B_WIN | DRAW
  "endedAt": "2026-12-01T14:20:00.000Z", // * not more than 5 min in the future
  "startedAt": "2026-12-01T14:17:12.000Z",
  "endReason": "FOUR_IN_A_ROW",          // FOUR_IN_A_ROW | BOARD_FULL | TIMEOUT | DISCONNECT | RESIGN
  "moveCount": 17                        // 0–42
}
```

Unknown players are created automatically with rating 1000.

Responses:

```jsonc
201 { "matchId": "m_8f3a12bc", "ratings": { "richard": 1048, "lukas": 984 }, "ratingChanges": { "richard": 16, "lukas": -16 }, "rated": true }
200 { ...the original answer..., "duplicate": true }      // same matchId again — NOT counted twice
400 { "error": "VALIDATION_ERROR", "message": "..." }     // missing field, bad result, playerA == playerB, endedAt in the future, …
```

- `ratings` (always) and `ratingChanges` (always) let the game server show the new ELO right after the game.
- `rated: false` = the match was recorded, but did not change ELO (**anti-farming**: the same two players already played
  5 matches within the last 60 minutes). `ratings` then contain the unchanged values and `ratingChanges` are 0.
  The game server does not need this field.
- The game server re-sends a result after a timeout or 5xx (outbox), so the stats API **deduplicates by `matchId`**.
- The game server never sends matches against its development bot or abandoned matches (both players disconnected).

### `POST /subscriptions`

```json
{ "url": "http://<game-server>:3000/webhooks/stats", "events": ["player.rank_changed", "leaderboard.new_leader"] }
201 { "subscriptionId": "sub_1a2b3c4d", "url": "...", "events": [...], "createdAt": "..." }
200 { ...the existing subscription... }                    // the same URL again — no second subscription
400 { "error": "WEBHOOK_URL_UNREACHABLE", ... }            // the URL did not answer the test event
400 { "error": "WEBHOOK_URL_REJECTED", ... }               // the URL answered 4xx/5xx (401 = different secrets)
```

The game server calls it on every start when `PUBLIC_WEBHOOK_URL` is set (and retries every 30 s if it fails).
Before a NEW subscription is created, the stats API sends the URL a signed test event
`{ "eventId": "...", "type": "subscription.test", "occurredAt": "...", "data": {} }`;
the game server answers `200 { "status": "ignored" }` (unknown type), which is fine.

The stats API also has `GET /subscriptions` and `DELETE /subscriptions/{id}` (not used by the game server).

## 4. What happens when the other side is not available

| situation | behaviour |
|---|---|
| `GET rating` fails (timeout, network, 5xx) | the game server lets the player in with the last known rating (`CACHE`) or 1000 (`DEFAULT`) and shows that statistics are unavailable |
| 3 failures in a row | the game server stops calling the stats API for 10 s (circuit breaker) |
| `POST /matches` fails (timeout, network, 5xx) | the game server keeps the result in its **outbox** (saved in a file, survives a restart) and retries after 5 s, 15 s, 30 s, 1 min, 2 min, then every 5 min |
| `POST /matches` answers 401, 403, 408 or 429 | the game server keeps the result and retries (a wrong key can be fixed, a rate limit passes) |
| `POST /matches` answers another 4xx | the game server logs it as rejected and does not retry |
| the game server does not answer a webhook (timeout, network, 5xx) | the stats API retries after 1 s, 5 s, 30 s, 2 min, then marks the delivery `FAILED` |
| the game server answers a webhook with 400 / 401 | the stats API does not retry (the body or the signature is wrong) and logs it |
| either server restarts | nothing is lost: the game server's outbox and the stats API's webhook queue are saved in files |

Neither side stops working because of the other: games go on without the stats API, and the stats API
answers requests while the game server is down (webhooks wait in the queue).

## 5. Webhooks (stats API → game server)

`POST /webhooks/stats` on the subscribed URL.

Headers:

```
Content-Type: application/json
X-Webhook-Timestamp: 1796134800                         unix time in seconds (new for every attempt)
X-Webhook-Signature: sha256=<hex>                        HMAC-SHA256(secret, timestamp + "." + rawBody), lowercase hex
```

The shared secret is agreed outside the API (`.env`: `WEBHOOK_SECRET` in the stats API = `STATS_WEBHOOK_SECRET` in the game server).
The game server rejects requests whose timestamp is more than **300 s** away from its time (replay protection).
The signature is computed over the **exact bytes** of the body that are sent (`JSON.stringify` once, use the string for both).

Body — every event has the same envelope:

```jsonc
{
  "eventId": "evt_91c2f0aa",          // unique; the game server ignores an eventId it already processed
  "type": "player.rank_changed",
  "occurredAt": "2026-12-01T14:20:01.000Z",
  "data": { ... }
}
```

| type | sent when | data |
|---|---|---|
| `player.rank_changed` | a player's rank changed after a match | `{ "playerId": "richard", "oldRank": "SILVER", "newRank": "GOLD", "rating": 1205 }` |
| `leaderboard.new_leader` | the first place of the leaderboard changed | `{ "playerId": "richard", "rating": 1460 }` |
| `subscription.test` | only once, when a subscription is registered | `{}` |

Ranks: `BRONZE` < 1000 ≤ `SILVER` < 1200 ≤ `GOLD` < 1400 ≤ `DIAMOND`.

Answers of the game server:

| status | body | meaning for the stats API |
|---|---|---|
| 200 | `{ "status": "accepted", "eventId": "..." }` | processed |
| 200 | `{ "status": "duplicate", ... }` | already processed earlier, do not retry |
| 200 | `{ "status": "ignored", ... }` | unknown event type, do not retry |
| 400 | `{ "error": "INVALID_EVENT", "message": "..." }` | wrong body, do not retry |
| 401 | `{ "error": "INVALID_SIGNATURE", "message": "..." }` | wrong secret / timestamp / signature, do not retry |
| 5xx / no answer | | retry later |

### Signing in Node.js

```js
const timestamp = Math.floor(Date.now() / 1000);
const rawBody = JSON.stringify(event);           // send exactly this string as the body
const signature = 'sha256=' + crypto.createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex');
```

### Test vector — both implementations must produce exactly this

| | |
|---|---|
| secret | `test-vector-secret` |
| timestamp | `1796134800` |
| raw body (one line, no spaces) | `{"eventId":"evt_test_vector","type":"player.rank_changed","occurredAt":"2026-12-01T14:20:00.000Z","data":{"playerId":"richard","oldRank":"SILVER","newRank":"GOLD","rating":1205}}` |
| expected `X-Webhook-Signature` | `sha256=0d157ae554ea49eb4ce69e34b1496f4e573c548d9dd244448b9024fde796f59e` |

Check from a terminal (Linux / macOS / Git Bash):

```bash
printf '%s' '1796134800.{"eventId":"evt_test_vector","type":"player.rank_changed","occurredAt":"2026-12-01T14:20:00.000Z","data":{"playerId":"richard","oldRank":"SILVER","newRank":"GOLD","rating":1205}}' \
  | openssl dgst -sha256 -hmac 'test-vector-secret'
```

The vector is checked by an automatic test in both projects (`webhookSignature.test.js` / `signature.test.js`).

## 6. Values to exchange (privately, not in the repository)

| value | stats API `.env` | game server `.env` |
|---|---|---|
| address of the stats API, e.g. `http://192.168.1.21:4000` | `PORT=4000` | `STATS_API_URL` |
| API key | `API_KEYS` (one of them) | `STATS_API_KEY` |
| webhook secret (32+ random characters) | `WEBHOOK_SECRET` | `STATS_WEBHOOK_SECRET` |
| webhook URL of the game server, e.g. `http://192.168.1.20:3000/webhooks/stats` | — (the game server registers it) | `PUBLIC_WEBHOOK_URL` |

For a local test on one computer the development values are: `http://localhost:4000`, `dev-api-key`, `dev-webhook-secret`,
`http://localhost:3000/webhooks/stats`. For the demo on two computers both must be on the same network
(and the firewall must allow ports 3000 and 4000), and the values must be new.

## 7. How to test the interaction

1. Start the **stats API** (`npm start`, port 4000), then the **game server** (`npm start`, port 3000).
   The game server log shows `[webhook] subscribed at the partner`, the stats API log `[subscriptions] sub_… registered`.
2. Contract check from the game server: `npm run check:partner` (read-only) and `npm run check:partner -- --write`.
   Every line must be ✓.
3. A real game: two browser windows on the game server, play one game. Game server log: `[outbox] m_… delivered`;
   stats API log: `[matches] m_…: alice 1000→1020, …` and `[webhooks] … delivered`; the browser shows the new ELO,
   and a rank change as a notification.
4. Check both sides: stats API `GET /webhooks/deliveries` (all `DELIVERED`), game server `GET /api/status`
   (`webhooks.accepted` grows, `webhooks.rejected` stays 0 — otherwise `lastRejection` says why).
5. **Stats API down**: stop it, play a game → the game page shows "statistics unavailable", game server
   `GET /api/status` shows `outbox.pending: 1`; start the stats API again → within about 15 s the result is delivered.
6. **Game server down**: stop it after a game that changes a rank → stats API `GET /webhooks/deliveries?status=RETRYING`;
   start it again within 2.5 min → the delivery becomes `DELIVERED` (later → `FAILED`, can be sent again with
   `POST /webhooks/deliveries/{id}/retry`).

## 8. Status of the originally open points

| # | point | agreed answer |
|---|---|---|
| 1 | endpoint for the rating | `GET /players/{playerId}/rating` (the full profile is `GET /players/{playerId}`) ✅ |
| 2 | `playerId` | lowercase name `[a-z0-9_-]{3,20}` ✅ |
| 3 | `ratings` / `ratingChanges` in the answer of `POST /matches` | both always present ✅ |
| 4 | duplicate `matchId` | `200` with the original answer + `"duplicate": true` (the game server also accepts 409) ✅ |
| 5 | wrong API key | `401 INVALID_API_KEY` ✅ |
| 6 | webhook retries + signature | 1 s, 5 s, 30 s, 2 min, then `FAILED`; test vector checked on both sides ✅ |
| 7 | values for the demo (section 6) | ⚠️ to be exchanged before the demo |
