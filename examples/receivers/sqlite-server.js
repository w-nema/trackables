#!/usr/bin/env node
/**
 * Zero-dependency SQLite receiver for `trackables` v2 POST batches using Node's built-in `node:sqlite`.
 * Requires Node.js >= 22.5 (built-in, zero npm packages).
 *
 * Run locally:
 *   PORT=8788 DB_PATH=./trackables.sqlite node examples/receivers/sqlite-server.js
 */

import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_MAX_BODY_BYTES,
  applyCorsHeaders,
  parseAndValidateBatch,
  readBoundedBody,
  sendJson
} from "./common.js";

const INIT_SQL = `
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
`;

/**
 * Create a zero-dependency SQLite HTTP handler with transactional idempotent `INSERT OR IGNORE`.
 *
 * @param {{
 *   dbPath: string,
 *   endpointPath?: string,
 *   allowedOrigin?: string,
 *   maxBodyBytes?: number
 * }} options
 */
export function createSqliteReceiver(options) {
  const dbPath = options.dbPath === ":memory:" ? ":memory:" : path.resolve(options.dbPath);
  const endpointPath = options.endpointPath ?? "/api/collect";
  const allowedOrigin = options.allowedOrigin ?? "*";
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;

  if (dbPath !== ":memory:") {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  db.exec(INIT_SQL);

  const insertStmt = db.prepare(`
    INSERT OR IGNORE INTO events (
      id, ts, received_at, visit_id, surface, ctx_id, policy,
      interacted, truncated_count, observed_at, payload_json, meta_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  function insertBatch(events) {
    let inserted = 0;
    db.exec("BEGIN");
    try {
      for (const ev of events) {
        const res = insertStmt.run(
          ev.id,
          ev.ts,
          ev.receivedAt,
          ev.visitId,
          ev.surface,
          ev.ctxId,
          ev.policy,
          ev.interacted ? 1 : 0,
          ev.truncatedCount,
          ev.observedAt,
          ev.policy === "data" ? JSON.stringify(ev.payload) : null,
          JSON.stringify(ev.meta)
        );
        inserted += Number(res.changes ?? 0);
      }
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
    return {
      inserted,
      duplicates: events.length - inserted
    };
  }

  async function handler(req, res) {
    applyCorsHeaders(res, allowedOrigin);

    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname !== endpointPath) {
      return sendJson(res, 404, { ok: false, error: "Not found." });
    }

    if (req.method === "OPTIONS") {
      res.statusCode = 204;
      return res.end();
    }

    if (req.method !== "POST") {
      return sendJson(res, 405, { ok: false, error: "Method not allowed." });
    }

    let rawBody;
    try {
      rawBody = await readBoundedBody(req, maxBodyBytes);
    } catch (err) {
      return sendJson(res, err.statusCode ?? 400, { ok: false, error: err.message });
    }

    const result = parseAndValidateBatch(rawBody);
    if (!result.ok) {
      return sendJson(res, result.statusCode, {
        ok: false,
        error: result.error,
        details: result.details
      });
    }

    const stats = insertBatch(result.events);
    return sendJson(res, 202, {
      ok: true,
      accepted: result.events.length,
      inserted: stats.inserted,
      duplicates: stats.duplicates
    });
  }

  function close() {
    db.close();
  }

  return { handler, db, close };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.PORT ?? 8788);
  const host = process.env.HOST ?? "127.0.0.1";
  const dbPath = process.env.DB_PATH ?? "./trackables.sqlite";
  const allowedOrigin = process.env.ALLOWED_ORIGIN ?? "*";

  const { handler, close } = createSqliteReceiver({ dbPath, allowedOrigin });
  const server = http.createServer(handler);
  server.listen(port, host, () => {
    console.log(`trackables SQLite receiver listening on http://${host}:${port}/api/collect (db: ${path.resolve(dbPath)})`);
  });
  process.on("SIGINT", () => {
    server.close(() => {
      close();
      process.exit(0);
    });
  });
}
