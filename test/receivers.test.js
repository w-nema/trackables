import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createJsonlReceiver } from "../examples/receivers/jsonl-server.js";
import { aggregateKAnonymous } from "../examples/receivers/common.js";

let hasNodeSqlite = false;
try {
  await import("node:sqlite");
  hasNodeSqlite = true;
} catch {
  hasNodeSqlite = false;
}

function makeEvent(overrides = {}) {
  return {
    id: "550e8400-e29b-41d4-a716-446655440000",
    ts: "2026-12-19T20:30:00.123Z",
    visitId: "550e8400-e29b-41d4-a716-446655440001",
    surface: "index.html",
    ctxId: "ctx-page-view",
    policy: "count",
    interacted: true,
    truncatedCount: 0,
    observedAt: "2026-12-19T20:30:00.100Z",
    meta: {},
    ...overrides
  };
}

async function withServer(handler, fn) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    return await fn(baseUrl);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test("JSONL receiver handles JSON, preflight-free text/plain, OPTIONS CORS, fail-closed 400, and 413 body cap", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "trackables-jsonl-"));
  try {
    const { handler } = createJsonlReceiver({
      dataDir: tmpDir,
      allowedOrigin: "https://trackables.osislive.com",
      maxBodyBytes: 2048
    });

    await withServer(handler, async (baseUrl) => {
      // 1. OPTIONS CORS preflight
      const optRes = await fetch(`${baseUrl}/api/collect`, { method: "OPTIONS" });
      assert.equal(optRes.status, 204);
      assert.equal(optRes.headers.get("access-control-allow-origin"), "https://trackables.osislive.com");
      assert.equal(optRes.headers.get("access-control-allow-methods"), "POST, OPTIONS");

      // 2. Valid application/json POST
      const ev1 = makeEvent({ id: "550e8400-e29b-41d4-a716-446655440010" });
      const res1 = await fetch(`${baseUrl}/api/collect`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ schemaVersion: 2, configVersion: "2.0", events: [ev1] })
      });
      assert.equal(res1.status, 202);
      const body1 = await res1.json();
      assert.equal(body1.ok, true);
      assert.equal(body1.accepted, 1);

      // 3. Valid cross-origin preflight-free text/plain POST
      const ev2 = makeEvent({
        id: "550e8400-e29b-41d4-a716-446655440011",
        ctxId: "ctx-nav-click",
        policy: "data",
        payload: { href: "about.html" }
      });
      const res2 = await fetch(`${baseUrl}/api/collect`, {
        method: "POST",
        headers: { "content-type": "text/plain;charset=UTF-8" },
        body: JSON.stringify({ schemaVersion: 2, configVersion: "2.0", events: [ev2] })
      });
      assert.equal(res2.status, 202);

      // 4. Fail-closed rejection on count event with leaked payload (must NOT write to disk)
      const leaked = makeEvent({
        id: "550e8400-e29b-41d4-a716-446655440012",
        policy: "count",
        payload: { leaked: true }
      });
      const resBad = await fetch(`${baseUrl}/api/collect`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ schemaVersion: 2, configVersion: "2.0", events: [leaked] })
      });
      assert.equal(resBad.status, 400);

      // 5. Oversized payload rejected with 413
      const resBig = await fetch(`${baseUrl}/api/collect`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "x".repeat(3000)
      });
      assert.equal(resBig.status, 413);

      // Verify exactly 2 lines persisted in daily UTC JSONL file
      const files = fs.readdirSync(tmpDir).filter((f) => f.endsWith(".jsonl"));
      assert.equal(files.length, 1);
      const lines = fs
        .readFileSync(path.join(tmpDir, files[0]), "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l));
      assert.equal(lines.length, 2);
      assert.equal(lines[0].id, ev1.id);
      assert.equal(Object.hasOwn(lines[0], "payload"), false);
      assert.deepEqual(lines[1].payload, { href: "about.html" });
    });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test(
  "SQLite receiver persists batches idempotently with INSERT OR IGNORE and supports lab manual analytics SQL",
  { skip: !hasNodeSqlite },
  async () => {
    const { createSqliteReceiver } = await import("../examples/receivers/sqlite-server.js");
    const receiver = createSqliteReceiver({ dbPath: ":memory:" });

    try {
      await withServer(receiver.handler, async (baseUrl) => {
        const visit1 = "550e8400-e29b-41d4-a716-446655440001";
        const visit2 = "550e8400-e29b-41d4-a716-446655440002";
        const batch = [
          makeEvent({
            id: "550e8400-e29b-41d4-a716-446655440101",
            visitId: visit1,
            ctxId: "ctx-page-view",
            policy: "count",
            interacted: true
          }),
          makeEvent({
            id: "550e8400-e29b-41d4-a716-446655440102",
            visitId: visit1,
            ctxId: "ctx-nav-click",
            policy: "data",
            interacted: true,
            payload: { href: "concepts.html" }
          }),
          makeEvent({
            id: "550e8400-e29b-41d4-a716-446655440103",
            visitId: visit2,
            ctxId: "ctx-page-view",
            policy: "count",
            interacted: false
          }),
          makeEvent({
            id: "550e8400-e29b-41d4-a716-446655440104",
            visitId: visit1,
            ctxId: "ctx-san-length",
            policy: "data",
            interacted: true,
            truncatedCount: 2,
            payload: { value: "6-20" }
          })
        ];

        // First POST inserts all 4 rows
        const res1 = await fetch(`${baseUrl}/api/collect`, {
          method: "POST",
          headers: { "content-type": "text/plain;charset=UTF-8" },
          body: JSON.stringify({ schemaVersion: 2, configVersion: "2.0", events: batch })
        });
        assert.equal(res1.status, 202);
        const body1 = await res1.json();
        assert.deepEqual(body1, { ok: true, accepted: 4, inserted: 4, duplicates: 0 });

        // Exact retry POST is idempotent (0 inserted, 4 duplicates)
        const resRetry = await fetch(`${baseUrl}/api/collect`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ schemaVersion: 2, configVersion: "2.0", events: batch })
        });
        assert.equal(resRetry.status, 202);
        const bodyRetry = await resRetry.json();
        assert.deepEqual(bodyRetry, { ok: true, accepted: 4, inserted: 0, duplicates: 4 });

        // Verify lab manual SQL queries execute and return exact results
        const total = receiver.db.prepare("SELECT COUNT(*) AS n FROM events").get();
        assert.equal(total.n, 4);

        const crawlerShare = receiver.db
          .prepare(
            "SELECT SUM(CASE WHEN interacted = 0 THEN 1 ELSE 0 END) AS uninteracted FROM events"
          )
          .get();
        assert.equal(crawlerShare.uninteracted, 1);

        const bucketRow = receiver.db
          .prepare(
            "SELECT json_extract(payload_json, '$.value') AS bucket FROM events WHERE ctx_id = 'ctx-san-length'"
          )
          .get();
        assert.equal(bucketRow.bucket, "6-20");

        const truncRow = receiver.db
          .prepare("SELECT MAX(truncated_count) AS max_trunc FROM events WHERE ctx_id = 'ctx-san-length'")
          .get();
        assert.equal(truncRow.max_trunc, 2);
      });
    } finally {
      receiver.close();
    }
  }
);

test("aggregateKAnonymous suppresses terms below minCount and skips visit-linked events by default", () => {
  const mk = (phrase, visitId = null) =>
    makeEvent({
      visitId,
      ctxId: "ctx-search-zero-hit",
      policy: "data",
      payload: { phrase }
    });

  const events = [
    mk("trackables config"),
    mk("trackables config"),
    mk("trackables config"),
    mk("trackables config"),
    mk("trackables config"),
    mk("docker volume"),
    mk("docker volume"),
    mk("rare typo once"),
    mk("linked secret phrase", "550e8400-e29b-41d4-a716-446655440001")
  ];

  const report = aggregateKAnonymous(events, {
    ctxId: "ctx-search-zero-hit",
    field: "phrase",
    minCount: 5
  });

  assert.deepEqual(report.released, [{ value: "trackables config", count: 5 }]);
  assert.equal(report.suppressedTerms, 2);
  assert.equal(report.suppressedEvents, 3);
  assert.equal(report.skippedLinked, 1);
});
