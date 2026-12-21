# `trackables` Ingest Lab Manual

A practical guide to sending `trackables` v2 `POST` batches from the browser and receiving them with zero-dependency **JSONL**, **SQLite**, or **Edge Worker** backends—without leaking PII or breaking `pagehide` delivery with CORS preflights.

---

## 1. The Wire Envelope

Both `createBeaconTransport(endpoint)` and `createFetchTransport(endpoint)` send a `POST` request with a JSON batch envelope:

```json
{
  "schemaVersion": 2,
  "configVersion": "2.0",
  "sentAt": "2026-12-19T20:30:05.000Z",
  "events": [
    {
      "id": "550e8400-e29b-41d4-a716-446655440000",
      "ts": "2026-12-19T20:30:00.123Z",
      "visitId": "550e8400-e29b-41d4-a716-446655440001",
      "surface": "index.html",
      "ctxId": "ctx-nav-link-click",
      "policy": "data",
      "interacted": true,
      "truncatedCount": 0,
      "observedAt": "2026-12-19T20:29:59.980Z",
      "payload": { "href": "about.html" },
      "meta": {}
    }
  ]
}
```

Key transport guarantees built into `src/transports.js`:
- `credentials: "omit"` — cookies and HTTP auth headers are never sent.
- `referrerPolicy: "no-referrer"` — `Referer` header is stripped.
- `keepalive: true` — allows delivery to complete during tab close or navigation.
- Failed/rejected flushes re-queue the batch automatically so transient network errors do not silently drop events.

---

## 2. Client `POST` Methods & CORS Matrix

Choose the transport configuration that matches your deployment topology:

| Topology | Recommended Client Config | `OPTIONS` Preflight? | Server CORS Requirement |
|---|---|---|---|
| **Same-origin** (`app.example.com` → `/api/collect`) | `createBeaconTransport("/api/collect")` | **No** | None needed |
| **Cross-origin, unload-reliable** (`site.example.com` → `ingest.example.com/api/collect`) | `createBeaconTransport(url, { contentType: "text/plain;charset=UTF-8" })` | **No** (CORS simple request) | `Access-Control-Allow-Origin: https://site.example.com` (or `*`), parse JSON text body |
| **Cross-origin, strict JSON** | `createFetchTransport(url)` or `createBeaconTransport(url)` | **Yes** (`application/json` triggers preflight) | Handle `OPTIONS` → `204` + `Access-Control-Allow-Origin`, `Access-Control-Allow-Methods: POST, OPTIONS`, `Access-Control-Allow-Headers: content-type` |
| **Offline / Playground / CI** | `createMemoryTransport()` or `createConsoleTransport()` | N/A | None |

### Method A — Same-Origin Beacon + Keepalive Fallback (Recommended)

```js
import { createCollector, createBeaconTransport } from "trackables";

const collector = createCollector(config, {
  transport: createBeaconTransport("/api/collect")
});
collector.attach();
```

### Method B — Cross-Origin Preflight-Free Beacon (`pagehide`-safe)

Sending `application/json` across origins forces a CORS `OPTIONS` preflight, which browsers may cancel during `pagehide`. Setting `contentType: "text/plain;charset=UTF-8"` keeps the request CORS-safelisted while sending identical UTF-8 JSON bytes:

```js
import { createCollector, createBeaconTransport } from "trackables";

const collector = createCollector(config, {
  transport: createBeaconTransport("https://ingest.example.com/api/collect", {
    contentType: "text/plain;charset=UTF-8"
  })
});
collector.attach();
```

### Method C — Explicit `fetch` with Custom Headers

```js
import { createCollector, createFetchTransport } from "trackables";

const collector = createCollector(config, {
  transport: createFetchTransport("https://ingest.example.com/api/collect", {
    headers: { "x-app-env": "prod" },
    keepalive: true
  })
});
collector.attach();
```

### Method D — Custom Transport Adapter

Any function `(batch, context) => { ok: boolean }` (sync or async) works as a transport—for example, batching into `IndexedDB`, a Service Worker, or a custom SDK:

```js
const collector = createCollector(config, {
  transport: async (batch, context) => {
    const res = await fetch("/custom-ingest", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ events: batch, reason: context.reason }),
      keepalive: true,
      credentials: "omit",
      referrerPolicy: "no-referrer"
    });
    return { ok: res.ok, status: res.status };
  }
});
```

---

## 3. Lab 1 — Zero-Dependency Append-Only JSONL Receiver

Runnable reference implementation: [`examples/receivers/jsonl-server.js`](../examples/receivers/jsonl-server.js) (shared validation in [`examples/receivers/common.js`](../examples/receivers/common.js)).

### Start the Receiver

```bash
PORT=8787 DATA_DIR=./tmp-events node examples/receivers/jsonl-server.js
```

What it enforces on every `POST /api/collect`:
1. **Body cap (`64 KiB`)** → returns `413` if exceeded.
2. **Both `application/json` and `text/plain`** accepted (handles preflight-free beacons and standard fetch).
3. **Fail-closed schema validation** via `validateEvent()` — if any event in the batch violates `trackables-event` v2 (e.g., a `count` event carrying `payload`), the entire batch returns `400` and zero lines are written.
4. **Zero-PII construction** — never reads or stores IP address, `User-Agent`, cookies, or `Referer`, and copies only validated fields plus a server-stamped UTC `receivedAt`.
5. **Daily UTC partitioning** — appends one JSON record per line to `events-YYYY-MM-DD.jsonl`.

### Smoke Test with `curl`

```bash
curl -i -X POST http://127.0.0.1:8787/api/collect \
  -H "Content-Type: text/plain;charset=UTF-8" \
  -d '{
    "schemaVersion": 2,
    "configVersion": "2.0",
    "sentAt": "2026-12-19T20:30:05.000Z",
    "events": [{
      "id": "550e8400-e29b-41d4-a716-446655440000",
      "ts": "2026-12-19T20:30:00.123Z",
      "visitId": "550e8400-e29b-41d4-a716-446655440001",
      "surface": "index.html",
      "ctxId": "ctx-page-view",
      "policy": "count",
      "interacted": true,
      "truncatedCount": 0,
      "observedAt": "2026-12-19T20:30:00.100Z",
      "meta": {}
    }]
  }'
```

### Querying JSONL Files

With `jq`:

```bash
# Count events per ctxId (human-interacted visits only)
jq -s 'map(select(.interacted == true)) | group_by(.ctxId) | map({ctxId: .[0].ctxId, count: length})' tmp-events/events-*.jsonl
```

With DuckDB:

```sql
SELECT surface, ctxId, COUNT(*) AS events, SUM(CASE WHEN interacted THEN 0 ELSE 1 END) AS uninteracted
FROM read_json_auto('tmp-events/events-*.jsonl')
GROUP BY surface, ctxId
ORDER BY events DESC;
```

---

## 4. Lab 2 — Zero-Dependency SQLite Receiver (`node:sqlite`)

Runnable reference implementation: [`examples/receivers/sqlite-server.js`](../examples/receivers/sqlite-server.js). Uses Node.js's built-in `node:sqlite` (`DatabaseSync`, Node >= 22.5)—**zero npm dependencies**.

### Start the Receiver

```bash
PORT=8788 DB_PATH=./tmp-events/trackables.sqlite node examples/receivers/sqlite-server.js
```

### Schema & Idempotency

```sql
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;

CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  ts TEXT NOT NULL,
  received_at TEXT NOT NULL,
  visit_id TEXT,
  surface TEXT NOT NULL,
  ctx_id TEXT NOT NULL,
  policy TEXT NOT NULL,
  interacted INTEGER NOT NULL,
  truncated_count INTEGER NOT NULL,
  observed_at TEXT NOT NULL,
  payload_json TEXT,
  meta_json TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_events_surface_ctx ON events(surface, ctx_id);
CREATE INDEX IF NOT EXISTS idx_events_ts ON events(ts);
```

Because `id` is a collector-minted UUIDv4 `PRIMARY KEY` and batches run inside a single `BEGIN ... COMMIT` transaction using `INSERT OR IGNORE`, network retries never create duplicate rows. The JSON response reports `{ ok: true, accepted, inserted, duplicates }`.

### Ready-to-Run Analytical SQL Queries

**1. Click-through rate against `load` denominator (interacted visits only):**

```sql
WITH loads AS (
  SELECT surface, COUNT(DISTINCT visit_id) AS visit_loads
  FROM events
  WHERE ctx_id = 'ctx-page-view' AND interacted = 1 AND visit_id IS NOT NULL
  GROUP BY surface
),
clicks AS (
  SELECT surface, COUNT(DISTINCT visit_id) AS visit_clicks
  FROM events
  WHERE ctx_id = 'ctx-nav-click' AND interacted = 1 AND visit_id IS NOT NULL
  GROUP BY surface
)
SELECT
  l.surface,
  l.visit_loads,
  COALESCE(c.visit_clicks, 0) AS visit_clicks,
  ROUND(100.0 * COALESCE(c.visit_clicks, 0) / l.visit_loads, 2) AS ctr_pct
FROM loads l
LEFT JOIN clicks c ON c.surface = l.surface;
```

**2. Uninteracted (likely crawler/monitor) traffic share without IP or User-Agent:**

```sql
SELECT
  surface,
  COUNT(*) AS total_events,
  SUM(CASE WHEN interacted = 0 THEN 1 ELSE 0 END) AS uninteracted_events,
  ROUND(100.0 * SUM(CASE WHEN interacted = 0 THEN 1 ELSE 0 END) / COUNT(*), 2) AS uninteracted_pct
FROM events
GROUP BY surface;
```

**3. Ring-buffer truncation audit (`cbs` overflow detection):**

```sql
SELECT
  ctx_id,
  COUNT(*) AS emitted_rows,
  MAX(truncated_count) AS max_truncated_count,
  SUM(CASE WHEN truncated_count > 0 THEN 1 ELSE 0 END) AS rows_after_truncation
FROM events
GROUP BY ctx_id
HAVING max_truncated_count > 0;
```

**4. Sanitized free-text `lengthBucket` distribution (SQLite JSON1 built-in):**

```sql
SELECT
  json_extract(payload_json, '$.value') AS length_bucket,
  COUNT(*) AS occurrences
FROM events
WHERE ctx_id = 'ctx-san-length' AND payload_json IS NOT NULL
GROUP BY length_bucket
ORDER BY occurrences DESC;
```

---

## 5. Lab 3 — Minimal Edge Receiver (Cloudflare Worker Pattern)

When hosting a static frontend on GitHub Pages or Cloudflare Pages and pairing it with a tiny edge endpoint:

```js
import { validateEvent } from "trackables";

export default {
  async fetch(request, env) {
    const cors = {
      "Access-Control-Allow-Origin": "https://trackables.osislive.com",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "content-type",
      "Referrer-Policy": "no-referrer"
    };

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: cors });
    }
    if (request.method !== "POST") {
      return new Response("Method Not Allowed", { status: 405, headers: cors });
    }

    const text = await request.text();
    if (text.length > 65536) {
      return new Response("Payload Too Large", { status: 413, headers: cors });
    }

    const envelope = JSON.parse(text);
    if (envelope?.schemaVersion !== 2 || !Array.isArray(envelope.events)) {
      return new Response("Invalid envelope", { status: 400, headers: cors });
    }

    for (const ev of envelope.events) {
      if (!validateEvent(ev).valid) {
        return new Response("Invalid event", { status: 400, headers: cors });
      }
    }

    // Write validated events to D1 (SQLite), R2 (JSONL), or a Queue here.
    return Response.json({ ok: true, accepted: envelope.events.length }, { status: 202, headers: cors });
  }
};
```

---

## 6. Programmatic Capture with `trigger: "code"` & `collector.codeLog()`

DOM selectors cover user clicks, loads, and visibility, but two common frontend cases originate in application logic rather than a single DOM element:
1. **Structured error state inside `try/catch`** (e.g., error code, workflow step, retry count).
2. **Cascaded session behavior** (e.g., an in-memory navigation trail or multi-step funnel state).

Declare them explicitly in `trackables.config.json` with `trigger: "code"`, `selector: null`, `jsEvent: null` (and `dataFields` only—`propFields` is forbidden because no DOM element is involved). Under `policy: "data"`, `dataFields` defaults to `["module", "fn"]` when omitted, or you can include `"module"` and `"fn"` alongside domain fields:

```json
{
  "ctxId": "ctx-checkout-error",
  "surface": "*",
  "trigger": "code",
  "selector": null,
  "jsEvent": null,
  "policy": "data",
  "dataFields": ["module", "fn", "errorCode", "step", "retryCount"],
  "sanitizers": {
    "errorCode": {
      "type": "allowlist",
      "values": ["TIMEOUT", "VALIDATION", "NETWORK"],
      "fallback": "__other__"
    }
  },
  "cbs": 16
},
{
  "ctxId": "ctx-session-path",
  "surface": "*",
  "trigger": "code",
  "selector": null,
  "jsEvent": null,
  "policy": "data",
  "dataFields": ["module", "fn", "path", "depth"],
  "cbs": 10
}
```

Then invoke `collector.codeLog(ctxId, data)` from code:

```js
// 1) try/catch with state — undeclared keys (token, email, err.stack) are dropped automatically
try {
  await submitOrder(state);
} catch (err) {
  collector.codeLog("ctx-checkout-error", {
    module: "checkout.js",
    fn: "submitOrder",
    errorCode: err.code,
    step: state.step,
    retryCount: state.retries,
    authToken: state.token // not in dataFields -> physically ignored
  });
}

// 2) Cascaded navigation path stored in a JS variable
collector.codeLog("ctx-session-path", {
  module: "router.js",
  fn: "recordTrail",
  path: navTrail.join(" > "),
  depth: navTrail.length
});
```

### Guarding Against Accidental PII in `codeLog()` Fields

What if a developer passes a route like `/users/alice@example.com/settings` into a legitimate unsanitized `path` field?

1. **Built-in runtime PII guard (enabled by default):** Every unsanitized string field in `codeLog()` is checked by `detectPiiPattern()` for high-confidence structured PII (`email`, `jwt`, `ssn`, and `secret-query-param` such as `?email=` or `?token=`). Matching fields are **physically dropped** before emit and reported to `onSanitizerDrop({ ctxId, field, reason: "pii-pattern-detected", pattern })`.
2. **Opt-in strict sanitizer enforcement:** Pass `requireCodeSanitizers: true` (or `npx trackables check --require-code-sanitizers ...` in CI) to reject *any* `trigger: "code"` `dataField` that lacks an explicit sanitizer (`allowlist`, `lengthBucket`, `nonEmpty`, `hashPrefix`, or `scrubText`).
3. **Honest limit:** Pattern matching is a safety net, not a mathematical proof—regex cannot reliably detect arbitrary person names like `"Jane Doe"` inside free text. Whenever strict zero-PII guarantees are required, attach `allowlist` or `hashPrefix`, or combine `scrubText` with `unlinkIdentity: true` and receiver-side k-anonymity thresholding (Section 7).

### Example SQLite Query for Programmatic Errors & Paths

```sql
-- Top checkout error codes by workflow step
SELECT
  json_extract(payload_json, '$.errorCode') AS error_code,
  json_extract(payload_json, '$.step') AS step,
  COUNT(*) AS occurrences
FROM events
WHERE ctx_id = 'ctx-checkout-error' AND payload_json IS NOT NULL
GROUP BY error_code, step
ORDER BY occurrences DESC;
```

---

## 7. Anonymous Semantic Text (`scrubText`), `unlinkIdentity`, & k-Anonymity Release

Some UX questions—such as discovering which topics return **zero results** in site search—benefit from short semantic keywords, yet raw search queries can leak accidental PII or chain into user profiles. `trackables` solves this across three layers working together:

1. **Client-side `scrubText` sanitizer:** Fails closed (`null` + `onSanitizerDrop({ reason: "scrub-text-dropped" })`) if `detectPiiPattern()` matches or if a URL, API token, bearer secret, phone number, or IPv4 address appears. Otherwise strips punctuation and optionally digit-bearing tokens (`dropDigits: true`), lowercases, and caps output to short words (`maxTokens: 4`, `maxTokenLength: 24`).
2. **Per-trackable `unlinkIdentity: true`:** Physically forces `visitId: null` on events emitted by that specific trackable even when top-level `identity.mode` is `"visit"`, so scrubbed phrases can never be linked to a visitor's session funnel.
3. **Receiver-side k-anonymity gate (`aggregateKAnonymous`):** Suppresses any phrase observed fewer than `minCount` times (default `5`) and skips visit-linked rows (`visitId !== null`) by default, so rare typos or uniquely identifying inputs never reach reports or published datasets.

> **Tip for site search boxes:** Pass queries via URL fragments (`search.html#q=...`) rather than query strings (`search.html?q=...`) so standard web server access logs never record typed search text alongside client IP addresses.

### Config Declaration

```json
{
  "ctxId": "ctx-search-zero-hit",
  "surface": "search.html",
  "trigger": "code",
  "selector": null,
  "jsEvent": null,
  "policy": "data",
  "dataFields": ["phrase"],
  "sanitizers": {
    "phrase": {
      "type": "scrubText",
      "maxTokens": 4,
      "maxTokenLength": 24,
      "dropDigits": true,
      "lowercase": true
    }
  },
  "unlinkIdentity": true,
  "cbs": 32
}
```

### Browser Invocation (Zero-Hit Only)

```js
if (searchResults.length === 0) {
  collector.codeLog("ctx-search-zero-hit", { phrase: rawQuery });
  // Example: "How to pin Python notebooks 2026?" -> visitId: null, payload: { phrase: "how to pin python" }
  // Example: "contact alice@example.com"         -> visitId: null, payload: { phrase: null } + onSanitizerDrop
}
```

### Receiver Aggregation with `aggregateKAnonymous()`

```js
import { aggregateKAnonymous } from "./examples/receivers/common.js";

const report = aggregateKAnonymous(events, {
  ctxId: "ctx-search-zero-hit",
  field: "phrase",
  minCount: 5 // drop every phrase seen < 5 times
});
// report.released         -> [{ value: "python notebook", count: 9 }, ...]
// report.suppressedTerms  -> count of distinct rare phrases withheld (raw text never returned)
// report.skippedLinked    -> any row with visitId !== null refused by default
```

### Equivalent SQLite k-Anonymity Query

```sql
SELECT
  json_extract(payload_json, '$.phrase') AS phrase,
  COUNT(*) AS occurrences
FROM events
WHERE ctx_id = 'ctx-search-zero-hit'
  AND visit_id IS NULL
  AND json_extract(payload_json, '$.phrase') IS NOT NULL
GROUP BY phrase
HAVING COUNT(*) >= 5
ORDER BY occurrences DESC, phrase ASC;
```

---

## 8. Privacy & Hardening Checklist

- **Validate server-side (`validateEvent`)**: Never store raw unvalidated client JSON; reconstruct stored records from allowlisted fields only.
- **Cap payload & batch size**: Enforce both byte limits (e.g., `64 KiB`) and per-batch event count caps (e.g., `200`).
- **Deduplicate on `id`**: Treat every event's UUIDv4 `id` as an idempotency key so retries on flaky connections stay exact.
- **Strip transport metadata**: Disable IP logging, `User-Agent`, and `Referer` in reverse proxies (Nginx/Caddy/Cloudflare) for the `/api/collect` route.
- **Keep limits transparent**: Public web ingest endpoints remain open to synthetic traffic, and `sessionStorage` `visitId` resets across new tabs or cleared storage. For cross-device/cross-restart aggregation, use `identity.mode: "custom"` with a host-minted anonymous **UUIDv4** (`getIdentity()` rejects non-UUID values like emails or numeric IDs fail-closed to `null`, and `validateEvent()` enforces UUIDv4-only server-side). Use `interacted` to separate non-interactive traffic rather than introducing invasive fingerprinting.
