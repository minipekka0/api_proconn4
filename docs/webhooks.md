# Webhooks of the Stats API

The stats API notifies subscribers (the Connect Four game server) about changes with **signed HTTP POST requests**.
The exact contract with the game server is in [partner-contract.md](./partner-contract.md); this file describes
how webhooks work on our side. All endpoints are also in [openapi.yaml](./openapi.yaml).

## 1. Subscribing

```http
POST /subscriptions
X-API-Key: dev-api-key
Content-Type: application/json

{ "url": "http://localhost:3000/webhooks/stats", "events": ["player.rank_changed", "leaderboard.new_leader"] }
```

| answer | when |
|---|---|
| `201` + subscription | new URL, the test event was accepted |
| `200` + the existing subscription | the same URL is already subscribed (the game server subscribes on every start) — `events` are updated |
| `400 VALIDATION_ERROR` | `url` is not an http(s) URL, or `events` contains an unknown type |
| `400 WEBHOOK_URL_UNREACHABLE` | the URL did not answer the test event at all (server not running, wrong IP/port, firewall) |
| `400 WEBHOOK_URL_REJECTED` | the URL answered with an error; `401`/`403` almost always means a **different `WEBHOOK_SECRET`** |

`events` is optional — without it the subscriber gets all events.

**Checking the URL.** Before a new subscription is created, we send the URL a signed test event
(`type: "subscription.test"`, `data: {}`) with a 1.5 s timeout. The game server answers `200 { "status": "ignored" }`
because it does not know the type — any `2xx` means the URL exists and accepts our signature.
The test is also recorded in the delivery history.

Other endpoints: `GET /subscriptions` (list, `?page&limit`), `DELETE /subscriptions/{subscriptionId}` (`204`;
waiting deliveries of that subscriber end as `FAILED`).

## 2. Events

Every event has the same envelope:

```json
{
  "eventId": "evt_3f9a01c2b7d4",
  "type": "player.rank_changed",
  "occurredAt": "2026-12-01T14:20:01.000Z",
  "data": { "playerId": "richard", "oldRank": "SILVER", "newRank": "GOLD", "rating": 1205 }
}
```

| type | sent when | `data` |
|---|---|---|
| `player.rank_changed` | after a rated match a player crossed a rank border (one event per player) | `playerId`, `oldRank`, `newRank`, `rating` |
| `leaderboard.new_leader` | after a match the first place by rating belongs to another player | `playerId`, `rating` |
| `subscription.test` | once, when a subscription is registered | `{}` |

Ranks: `BRONZE` < 1000 ≤ `SILVER` < 1200 ≤ `GOLD` < 1400 ≤ `DIAMOND`.
Leaderboard order: rating, then number of wins, then `playerId` alphabetically.

`eventId` is unique. One event can be delivered more than once (retry after a timeout, a restart during sending),
so the receiver must ignore an `eventId` it has already processed — the game server does.

## 3. Signature

```
X-Webhook-Timestamp: 1796134800
X-Webhook-Signature: sha256=<hex>      hex = HMAC-SHA256(WEBHOOK_SECRET, timestamp + "." + rawBody)
```

- `rawBody` is exactly the string sent as the body. We call `JSON.stringify(event)` **once** when the event is created
  and store that string; every attempt sends the same bytes.
- Every attempt gets a **new timestamp** (and therefore a new signature): the receiver rejects timestamps older than 300 s,
  and a retry after 2 minutes must still be accepted.
- The receiver compares signatures with a constant-time comparison (`crypto.timingSafeEqual`).

Signing ([src/webhooks/signature.js](../src/webhooks/signature.js)):

```js
import crypto from 'node:crypto';

export function createSignatureHeaders(secret, rawBody, nowMs = Date.now()) {
  const timestamp = Math.floor(nowMs / 1000);
  const signature = 'sha256=' + crypto.createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex');
  return { 'X-Webhook-Timestamp': String(timestamp), 'X-Webhook-Signature': signature };
}
```

Verifying on the receiver side (what the game server does, also in [dev/mock-game-server.js](../dev/mock-game-server.js)):

```js
const expected = createSignature(secret, Number(request.get('X-Webhook-Timestamp')), rawBody);
const isValid = expected.length === received.length && crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(received));
const isFresh = Math.abs(Date.now() / 1000 - timestamp) <= 300;
```

Test vector (also an automatic test in `test/webhooks/signature.test.js`): secret `test-vector-secret`, timestamp `1796134800`,
body `{"eventId":"evt_test_vector","type":"player.rank_changed","occurredAt":"2026-12-01T14:20:00.000Z","data":{"playerId":"richard","oldRank":"SILVER","newRank":"GOLD","rating":1205}}`
→ `sha256=0d157ae554ea49eb4ce69e34b1496f4e573c548d9dd244448b9024fde796f59e`.

## 4. Delivery and retries

Webhooks never slow down the API: a match is saved, the HTTP answer is sent, and only **then** the deliveries start
(the game server waits at most 2.5 s for `POST /matches`).

Every event × every subscriber of its type = one **delivery** with this state machine
([src/webhooks/deliveryStateMachine.js](../src/webhooks/deliveryStateMachine.js)):

```
           ┌──────── 2xx ────────────────────────────▶ DELIVERED
  PENDING ─┼── 5xx / 408 / 429 / timeout / no answer ─▶ RETRYING ──┐  next attempt after 1 s, 5 s, 30 s, 2 min
           └── other 4xx (400, 401, …) ──────────────▶ FAILED    ◀─┘  after the 5th failed attempt, or a 4xx
                                                         │
  FAILED ── POST /webhooks/deliveries/{id}/retry ────────▶ PENDING     (manual retry with a fresh schedule)
```

| answer of the subscriber | what we do |
|---|---|
| `2xx` (`accepted`, `duplicate`, `ignored`) | `DELIVERED` |
| `5xx`, `408`, `429`, timeout (3 s), connection refused | `RETRYING`, next attempt after 1 s, 5 s, 30 s, 2 min; then `FAILED` |
| `400`, `401` and other `4xx` | `FAILED` at once — our body or signature is wrong, repeating does not help; logged |
| redirect `3xx` | `FAILED` (wrong URL; following it would turn the POST into a GET) |

- The queue is part of the data file (`data/db.json`). After a restart, `PENDING` / `RETRYING` deliveries are sent again.
- At most 5 deliveries run in parallel; a dead subscriber therefore never blocks the others.
- The history keeps the newest 1000 finished deliveries (`DELIVERY_HISTORY_LIMIT`); waiting ones are never removed.

## 5. Delivery history

```http
GET /webhooks/deliveries?status=FAILED&page=1&limit=20
```

```json
{
  "items": [
    {
      "deliveryId": "dlv_5e0c1a9b7f21",
      "eventId": "evt_3f9a01c2b7d4",
      "eventType": "player.rank_changed",
      "subscriptionId": "sub_1a2b3c4d",
      "url": "http://localhost:3000/webhooks/stats",
      "status": "FAILED",
      "attempts": 5,
      "createdAt": "2026-12-01T14:20:01.000Z",
      "lastAttemptAt": "2026-12-01T14:22:37.000Z",
      "nextAttemptAt": null,
      "deliveredAt": null,
      "lastStatusCode": null,
      "lastError": "ECONNREFUSED"
    }
  ],
  "page": 1, "limit": 20, "total": 1
}
```

`status` filter: `PENDING`, `RETRYING`, `DELIVERED`, `FAILED`. Newest first.
`GET /health` (without an API key) shows `pendingDeliveries` (PENDING + RETRYING) and `failedDeliveries`.

A `FAILED` delivery can be sent again: `POST /webhooks/deliveries/{deliveryId}/retry` → `202` (state `PENDING`).
Only `FAILED` deliveries can be retried (`409 INVALID_STATE` otherwise), and only while the subscription exists.
