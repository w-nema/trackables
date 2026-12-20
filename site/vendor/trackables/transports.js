/**
 * Built-in pluggable transports for `trackables` Core.
 * Every transport receives `(batch, context)` and returns `{ ok: boolean, ... }` (sync or Promise).
 */

/**
 * Create a `fetch(..., { keepalive: true })` JSON transport.
 * Defaults to `credentials: "omit"` and `referrerPolicy: "no-referrer"` to preserve zero-PII guarantees.
 *
 * @param {string} endpoint
 * @param {{ fetchImpl?: typeof fetch, headers?: Record<string, string>, keepalive?: boolean }} [options]
 */
export function createFetchTransport(endpoint, options = {}) {
  if (typeof endpoint !== "string" || endpoint.trim().length === 0) {
    throw new Error("createFetchTransport requires a non-empty endpoint URL.");
  }

  const fetchFn = options.fetchImpl ?? (typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : null);
  const keepalive = options.keepalive ?? true;
  const extraHeaders = options.headers ?? {};

  return async function fetchTransport(batch, context = {}) {
    if (!fetchFn) {
      return { ok: false, reason: "fetch-unavailable" };
    }
    const body = JSON.stringify({
      schemaVersion: context.schemaVersion ?? 2,
      configVersion: context.configVersion ?? null,
      sentAt: new Date().toISOString(),
      events: batch
    });

    try {
      const response = await fetchFn(endpoint, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...extraHeaders
        },
        body,
        keepalive,
        credentials: "omit",
        referrerPolicy: "no-referrer"
      });
      if (!response || response.ok) {
        return { ok: true, status: response?.status ?? 200 };
      }
      return { ok: false, reason: "http-error", status: response.status };
    } catch (error) {
      return { ok: false, reason: "network-error", error };
    }
  };
}

/**
 * Create a `navigator.sendBeacon` transport with automatic `fetch(..., { keepalive: true })` fallback.
 *
 * @param {string} endpoint
 * @param {{
 *   navigatorImpl?: { sendBeacon?: (url: string, data: BodyInit) => boolean },
 *   fetchImpl?: typeof fetch,
 *   headers?: Record<string, string>,
 *   contentType?: string
 * }} [options]
 */
export function createBeaconTransport(endpoint, options = {}) {
  if (typeof endpoint !== "string" || endpoint.trim().length === 0) {
    throw new Error("createBeaconTransport requires a non-empty endpoint URL.");
  }

  const nav = options.navigatorImpl ?? (typeof globalThis.navigator !== "undefined" ? globalThis.navigator : null);
  const contentType = options.contentType ?? "application/json";
  const fallbackFetch = createFetchTransport(endpoint, {
    fetchImpl: options.fetchImpl,
    headers: options.headers,
    keepalive: true
  });

  return function beaconTransport(batch, context = {}) {
    const serialized = JSON.stringify({
      schemaVersion: context.schemaVersion ?? 2,
      configVersion: context.configVersion ?? null,
      sentAt: new Date().toISOString(),
      events: batch
    });

    if (nav && typeof nav.sendBeacon === "function") {
      try {
        const data = typeof Blob !== "undefined"
          ? new Blob([serialized], { type: contentType })
          : serialized;
        const queued = nav.sendBeacon(endpoint, data);
        if (queued) {
          return { ok: true, method: "beacon" };
        }
      } catch {
        // Fall through to keepalive fetch fallback
      }
    }

    return fallbackFetch(batch, context);
  };
}

/**
 * Create a developer debug transport that logs batches to the console.
 *
 * @param {{ info?: (...args: unknown[]) => void, log?: (...args: unknown[]) => void }} [logger]
 */
export function createConsoleTransport(logger = globalThis.console) {
  return function consoleTransport(batch, context = {}) {
    const fn = logger?.info ?? logger?.log;
    if (typeof fn === "function") {
      fn.call(logger, "[trackables]", {
        reason: context.reason ?? "flush",
        count: batch.length,
        events: batch
      });
    }
    return { ok: true, method: "console" };
  };
}

/**
 * Create an in-memory transport for offline inspection and testing.
 */
export function createMemoryTransport() {
  const batches = [];
  const events = [];

  function memoryTransport(batch, context = {}) {
    const cloned = batch.map((ev) => structuredClone ? structuredClone(ev) : JSON.parse(JSON.stringify(ev)));
    batches.push({ events: cloned, context: { ...context } });
    events.push(...cloned);
    return { ok: true, method: "memory" };
  }

  memoryTransport.batches = batches;
  memoryTransport.events = events;
  memoryTransport.clear = () => {
    batches.length = 0;
    events.length = 0;
  };

  return memoryTransport;
}
