#!/usr/bin/env node
/**
 * Zero-dependency append-only JSONL receiver for `trackables` v2 POST batches.
 *
 * Run locally:
 *   PORT=8787 DATA_DIR=./tmp-events node examples/receivers/jsonl-server.js
 */

import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_MAX_BODY_BYTES,
  applyCorsHeaders,
  parseAndValidateBatch,
  readBoundedBody,
  sendJson
} from "./common.js";

/**
 * Create a zero-dependency HTTP handler that validates `trackables` v2 batches
 * and appends them to daily UTC JSONL files (`events-YYYY-MM-DD.jsonl`).
 *
 * @param {{
 *   dataDir: string,
 *   endpointPath?: string,
 *   allowedOrigin?: string,
 *   maxBodyBytes?: number
 * }} options
 */
export function createJsonlReceiver(options) {
  const dataDir = path.resolve(options.dataDir);
  const endpointPath = options.endpointPath ?? "/api/collect";
  const allowedOrigin = options.allowedOrigin ?? "*";
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;

  fs.mkdirSync(dataDir, { recursive: true });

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

    const utcDay = result.receivedAt.slice(0, 10); // YYYY-MM-DD
    const filePath = path.join(dataDir, `events-${utcDay}.jsonl`);
    const lines = result.events.map((ev) => JSON.stringify(ev)).join("\n") + "\n";

    fs.appendFileSync(filePath, lines, "utf8");

    return sendJson(res, 202, {
      ok: true,
      accepted: result.events.length,
      file: path.basename(filePath)
    });
  }

  return { handler, dataDir };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.PORT ?? 8787);
  const host = process.env.HOST ?? "127.0.0.1";
  const dataDir = process.env.DATA_DIR ?? "./trackables-data";
  const allowedOrigin = process.env.ALLOWED_ORIGIN ?? "*";

  const { handler } = createJsonlReceiver({ dataDir, allowedOrigin });
  const server = http.createServer(handler);
  server.listen(port, host, () => {
    console.log(`trackables JSONL receiver listening on http://${host}:${port}/api/collect (dir: ${path.resolve(dataDir)})`);
  });
}
