import { validateEvent } from "../../src/index.js";

export const DEFAULT_MAX_BODY_BYTES = 64 * 1024; // 64 KiB
export const DEFAULT_MAX_BATCH_EVENTS = 200;

/**
 * Attach CORS headers safe for `credentials: "omit"` beacon/fetch requests.
 * @param {import("node:http").ServerResponse} res
 * @param {string} allowedOrigin
 */
export function applyCorsHeaders(res, allowedOrigin = "*") {
  res.setHeader("Access-Control-Allow-Origin", allowedOrigin);
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "content-type");
  res.setHeader("Access-Control-Max-Age", "86400");
  res.setHeader("Referrer-Policy", "no-referrer");
}

/**
 * Send a JSON HTTP response.
 */
export function sendJson(res, statusCode, body) {
  const payload = JSON.stringify(body);
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Content-Length", Buffer.byteLength(payload));
  res.end(payload);
}

/**
 * Read request body up to `maxBytes`, rejecting oversized payloads with HTTP 413.
 * Accepts both `application/json` and `text/plain` (for preflight-free cross-origin `sendBeacon`).
 *
 * @param {import("node:http").IncomingMessage} req
 * @param {number} [maxBytes]
 * @returns {Promise<string>}
 */
export function readBoundedBody(req, maxBytes = DEFAULT_MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;

    req.on("data", (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        const err = new Error(`Payload exceeds limit of ${maxBytes} bytes.`);
        err.statusCode = 413;
        reject(err);
        req.resume();
        return;
      }
      chunks.push(chunk);
    });

    req.on("end", () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks).toString("utf8"));
    });

    req.on("error", (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

/**
 * Parse and fail-closed validate an incoming `trackables` POST batch envelope.
 * Never reads or retains client IP, User-Agent, cookies, or Referer.
 *
 * @param {string} rawBody
 * @param {{ maxBatchEvents?: number }} [options]
 */
export function parseAndValidateBatch(rawBody, options = {}) {
  const maxBatchEvents = options.maxBatchEvents ?? DEFAULT_MAX_BATCH_EVENTS;

  let parsed;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return { ok: false, statusCode: 400, error: "Invalid JSON body." };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, statusCode: 400, error: "Envelope must be a JSON object." };
  }

  if (parsed.schemaVersion !== 2) {
    return { ok: false, statusCode: 400, error: "envelope.schemaVersion must be 2." };
  }

  if (!Array.isArray(parsed.events) || parsed.events.length === 0) {
    return { ok: false, statusCode: 400, error: "envelope.events must be a non-empty array." };
  }

  if (parsed.events.length > maxBatchEvents) {
    return {
      ok: false,
      statusCode: 413,
      error: `Batch exceeds maximum of ${maxBatchEvents} events.`
    };
  }

  const receivedAt = new Date().toISOString();
  const validated = [];

  for (let i = 0; i < parsed.events.length; i++) {
    const ev = parsed.events[i];
    const check = validateEvent(ev);
    if (!check.valid) {
      return {
        ok: false,
        statusCode: 400,
        error: `Event at index ${i} failed trackables-event v2 validation.`,
        details: check.errors
      };
    }

    // Reconstruct clean record from validated fields only (never trust extra client keys)
    const record = {
      id: ev.id,
      ts: ev.ts,
      receivedAt,
      visitId: ev.visitId,
      surface: ev.surface,
      ctxId: ev.ctxId,
      policy: ev.policy,
      interacted: ev.interacted,
      truncatedCount: ev.truncatedCount,
      observedAt: ev.observedAt,
      meta: ev.meta
    };
    if (ev.policy === "data") {
      record.payload = ev.payload;
    }
    validated.push(record);
  }

  return {
    ok: true,
    receivedAt,
    configVersion: typeof parsed.configVersion === "string" ? parsed.configVersion : null,
    events: validated
  };
}

/**
 * Aggregate scrubbed text values across validated events with a k-anonymity release gate.
 *
 * By default, only unlinked events (`visitId === null`, e.g. emitted via `unlinkIdentity: true`)
 * are eligible, and any term observed fewer than `minCount` times is suppressed so rare or
 * uniquely identifying phrases never reach reports or published datasets.
 *
 * @param {Array<{ ctxId?: string, visitId?: string | null, payload?: Record<string, unknown> }>} events
 * @param {{ ctxId: string, field: string, minCount?: number, requireUnlinked?: boolean }} options
 */
export function aggregateKAnonymous(events, options) {
  const ctxId = options?.ctxId;
  const field = options?.field;
  const minCount = Number.isInteger(options?.minCount) && options.minCount >= 1 ? options.minCount : 5;
  const requireUnlinked = options?.requireUnlinked !== false;

  if (typeof ctxId !== "string" || typeof field !== "string") {
    throw new Error("aggregateKAnonymous requires string options: ctxId and field.");
  }

  const counts = new Map();
  let skippedLinked = 0;

  for (const ev of Array.isArray(events) ? events : []) {
    if (!ev || ev.ctxId !== ctxId) continue;
    if (requireUnlinked && ev.visitId !== null) {
      skippedLinked += 1;
      continue;
    }
    const val = ev.payload && Object.hasOwn(ev.payload, field) ? ev.payload[field] : null;
    if (typeof val !== "string" || val.trim().length === 0) continue;
    counts.set(val, (counts.get(val) ?? 0) + 1);
  }

  const released = [];
  let suppressedTerms = 0;
  let suppressedEvents = 0;

  for (const [value, count] of counts.entries()) {
    if (count >= minCount) {
      released.push({ value, count });
    } else {
      suppressedTerms += 1;
      suppressedEvents += count;
    }
  }

  released.sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));

  return {
    ctxId,
    field,
    minCount,
    released,
    suppressedTerms,
    suppressedEvents,
    skippedLinked
  };
}
