# trackables

Zero-dependency, privacy-first, policy-driven declarative DOM/UI capture and selector linter.

**Live interactive playground:** https://trackables.osislive.com

## Why `trackables`?

- **Declarative & schema-enforced (`schemaVersion: 2`)**: Define what to observe in JSON (`ctxId`, `surface`, `trigger`, `selector`, `jsEvent`, `policy`, `cbs`). Invalid configs **fail closed** (`bound === 0`) before binding a single listener.
- **Privacy by construction**:
  - `count` and `timestamp` policies **physically omit** the `payload` key from emitted events.
  - `data` policy reads only declared `propFields` / `dataFields` (capped at 8 properties and 512-char strings).
  - Reading `<input>` or `<textarea>` `.value` without an approved sanitizer (`allowlist`, `lengthBucket`, `nonEmpty`, `hashPrefix`, `scrubText`) is rejected statically and dropped at runtime.
  - **`scrubText` sanitizer** strips emails, URLs, API tokens, phone numbers, IPs, punctuation, and optionally digits (`dropDigits: true`), lowercasing and capping short semantic phrases (e.g., `maxTokens: 4`, `maxTokenLength: 24`) while firing `onSanitizerDrop` when PII is blocked.
  - No cookies, no IP address, no User-Agent, no HTTP Referer (`credentials: "omit"`, `referrerPolicy: "no-referrer"`).
  - `visitId` is strictly **UUIDv4-only or `null`** across all identity modes (`visit`, `none`, and `custom`)—non-UUID values (emails, usernames, integer IDs) returned by `getIdentity()` fail closed to `null` via `onSanitizerDrop`.
  - **Per-trackable `unlinkIdentity: true`**: physically forces `visitId: null` on a specific trackable (such as scrubbed zero-hit search keywords) even when top-level `identity.mode` is `"visit"`, so free-text-derived signals can never be joined to a visit.
- **Framework-agnostic (Static HTML + SPA)**:
  - `event` uses document-level delegation (`e.target.closest(selector)`) with capture phase for non-bubbling events (`submit`, `focus`, `blur`, `invalid`), automatically capturing React/Vue/Svelte/HTMX/JS-rendered elements.
  - `load` records once per surface arrival (and on SPA `collector.notifyRouteChange()`) while binding zero DOM listeners.
  - `visible` uses `IntersectionObserver` + `MutationObserver`.
  - `code` (`collector.codeLog(ctxId, data)`) captures declarative `try/catch` error state and cascaded session variables with field allowlisting, sanitizers, `cbs` bounds, and a built-in runtime PII-pattern drop guard (`email`, `jwt`, `ssn`, secret query params).
- **Bounded ring-buffer accounting (`cbs`)**: Total occurrence counts remain exact and unbounded while per-trackable retained entries cap at `cbs` and track `truncatedCount` which informs the need to expand `cbs`.
- **Zero-PII bot separation (`interacted`)**: Starts `false` and flips `true` on the first `pointerdown`, `keydown`, or `scroll`.
- **Dead-selector linter CLI (`trackables check`)**: Catches broken `#id`/`.class` selectors, missing HTML surfaces, schema errors, and unsanitized free-text inputs in CI.

## Quick Start

### 1. Define `trackables.config.json`

```json
{
  "schemaVersion": 2,
  "configVersion": "2.0",
  "flushBatchSize": 20,
  "flushIntervalMs": 5000,
  "identity": {
    "mode": "visit",
    "storageKey": "trackables.visitId"
  },
  "trackables": [
    {
      "ctxId": "ctx-page-view",
      "surface": "*",
      "trigger": "load",
      "selector": "document",
      "jsEvent": null,
      "policy": "count",
      "cbs": null
    },
    {
      "ctxId": "ctx-nav-link-click",
      "surface": "index.html",
      "trigger": "event",
      "selector": "nav .nav-links a",
      "jsEvent": "click",
      "policy": "data",
      "propFields": ["href"],
      "cbs": 32
    }
  ]
}
```

### 2. Attach in the Browser (ESM, Zero Dependencies)

```js
import { createCollector, createBeaconTransport } from "trackables";
import config from "./trackables.config.json" with { type: "json" };

const collector = createCollector(config, {
  transport: createBeaconTransport("https://telemetry.example.com/ingest"),
  getMeta: (surface) => ({ appVersion: "1.0.0", surface })
});

const result = collector.attach();
if (!result.ok) {
  console.error("Invalid trackables config:", result.errors);
}

// For SPAs, notify on route transitions:
// collector.notifyRouteChange({ pathname: "/pricing" });

// For declared `trigger: "code"` trackables (dataFields defaults to ["module", "fn"]):
// collector.codeLog("ctx-app-error", { module: "checkout.js", fn: "submitOrder", errorCode: "TIMEOUT", step: 2 });
```

Built-in transports:
- `createBeaconTransport(endpoint, options)` (`navigator.sendBeacon` with `fetch(..., { keepalive: true })` fallback)
- `createFetchTransport(endpoint, options)` (`fetch(..., { keepalive: true, credentials: "omit", referrerPolicy: "no-referrer" })`)
- `createConsoleTransport(logger)` (dev debugging)
- `createMemoryTransport()` (offline inspection & unit tests)

If no `endpoint` or `transport` is configured, `collector.flush()` returns `{ sent: false, reason: "no-endpoint" }` and **preserves the buffer**.

### 3. Lint Config & HTML Selectors in CI

```bash
npx trackables check --config trackables.config.json --site-root ./dist
```

Options:
- `-c, --config <path>`: Path to `trackables-config` v2 JSON file.
- `-s, --site-root <dir>`: Directory of built HTML files to verify literal surfaces, `#id`/`.class` selector tokens, and `<input>`/`<textarea>` `.value` sanitization.
- `--forbid-unbounded-cbs`: Reject `cbs: -1` in strict mode.
- `--require-code-sanitizers`: Require a declared sanitizer on every `dataField` of `trigger: "code"` trackables.
- `--json`: Emit machine-readable JSON diagnostics.

## Production Footprint

A production website only ships **4 zero-dependency browser ES modules** (plus your site's `trackables.config.json`)—no build step required, and any bundler collapses them into a single file:

| File | Unminified | Gzipped | Role |
|---|---:|---:|---|
| `src/trackables.js` | 30.4 KB | 7.4 KB | Collector core, delegation, `codeLog`, `unlinkIdentity`, `cbs` ring buffer, lifecycle flush |
| `src/validator.js` | 19.8 KB | 4.5 KB | Fail-closed v2 config & event validation |
| `src/sanitizers.js` | 13.4 KB | 4.2 KB | `allowlist`, `lengthBucket`, `nonEmpty`, `hashPrefix` (SHA-256), `scrubText`, PII guard |
| `src/transports.js` | 4.6 KB | 1.5 KB | `sendBeacon`, `fetch`, `console`, `memory` transports |
| **Total** | **68.1 KB** | **17.6 KB** | **Zero external dependencies (before minification)** |

`bin/cli.js`, `src/linter.js`, `schemas/`, `test/`, `examples/`, `site/`, and `docs/` are dev/CI-only and are never shipped to browsers.

## Repository Layout

Open the repository root (`trackables/`) as your local workspace:

| Path | Role | Edit directly? |
|---|---|---|
| `src/` | Authentic source of truth (`trackables.js` browser collector, `validator.js`, `sanitizers.js`, `transports.js`, `linter.js`, and `.d.ts` types) | **Yes** |
| `bin/cli.js` | Node.js CLI entry point powering `npx trackables check` / `validate` | **Yes** |
| `schemas/` | Published Draft 2020-12 JSON Schemas (`trackables-config-v2`, `trackables-event-v2`) | **Yes** |
| `examples/` | Local lab practice pages (`examples/basic/`) and zero-dep JSONL & SQLite receivers (`examples/receivers/`) | **Yes** |
| `docs/` | Public documentation & [Ingest Lab Manual](docs/lab-manual.md) | **Yes** |
| `site/` | Self-contained static playground deployed to GitHub Pages (`trackables.osislive.com`) | **Yes** (except `site/vendor/`) |
| `site/vendor/trackables/` | Generated copy of `src/` + `schemas/` for static Pages hosting (`npm run build:site`) | **No** (synced via script) |
| `test/` | Unit, schema, CLI, receiver, and mutation self-test suites (`node:test`) | **Yes** |

## Emitted Event Shape (`trackables-event` v2)

```json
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
```

Published JSON Schemas (Draft 2020-12):
- `schemas/trackables-config-v2.schema.json`
- `schemas/trackables-event-v2.schema.json`

## Ingest Lab Manual (JSONL, SQLite & Edge Receivers)

See [docs/lab-manual.md](docs/lab-manual.md) for end-to-end `POST` transport recipes (same-origin, cross-origin preflight-free `text/plain` beacon, and `fetch`), anonymous `scrubText` + `unlinkIdentity` + k-anonymity recipes, and zero-dependency runnable reference receivers:
- [examples/receivers/jsonl-server.js](examples/receivers/jsonl-server.js) — append-only daily UTC JSONL files
- [examples/receivers/sqlite-server.js](examples/receivers/sqlite-server.js) — WAL-mode SQLite (`node:sqlite`) with transactional `INSERT OR IGNORE` deduplication and analytical SQL queries
- [examples/receivers/common.js](examples/receivers/common.js) — shared fail-closed batch validator and `aggregateKAnonymous()` k-anonymity release gate (`minCount`, `requireUnlinked: true`)

## Development & Mutation Self-Tests

```bash
npm run build:site     # Syncs browser ESM modules & schemas into site/vendor/trackables/
npm test               # Runs schema, validator, runtime, linter, and mutation suites
npm run test:mutations # Runs the mutation self-test suite directly
npm run check:example  # Lints examples/basic against its HTML surfaces
npm run check:site     # Lints the interactive showcase site/ against its HTML surfaces
```

## License

MIT
