import {
  DEFAULT_CODE_DATA_FIELDS,
  MAX_PAYLOAD_PROPERTIES,
  MAX_PAYLOAD_STRING_LENGTH,
  UUID_V4_PATTERN,
  validateConfig,
  validateEvent
} from "./validator.js";
import { detectPiiPattern, sanitizeValue } from "./sanitizers.js";
import {
  createBeaconTransport,
  createConsoleTransport,
  createFetchTransport,
  createMemoryTransport
} from "./transports.js";

export {
  validateConfig,
  validateEvent,
  detectPiiPattern,
  sanitizeValue,
  createBeaconTransport,
  createConsoleTransport,
  createFetchTransport,
  createMemoryTransport
};

export const DEFAULT_FLUSH_BATCH_SIZE = 20;
export const DEFAULT_FLUSH_INTERVAL_MS = 5000;
export const DEFAULT_IDENTITY_STORAGE_KEY = "trackables.visitId";

/**
 * DOM events that do not bubble and therefore require capture-phase delegation on `document`.
 */
export const NON_BUBBLING_EVENTS = Object.freeze(
  new Set([
    "submit",
    "focus",
    "blur",
    "invalid",
    "mouseenter",
    "mouseleave",
    "load",
    "error",
    "scroll",
    "toggle"
  ])
);

const ATTRIBUTE_PREFERRED_PROPS = new Set(["href", "src", "action", "formaction", "target", "rel"]);

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function toCamelCase(name) {
  return String(name).replace(/-([a-z0-9])/gi, (_, ch) => ch.toUpperCase());
}

function toKebabCase(name) {
  return String(name)
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .toLowerCase();
}

/**
 * Generate an RFC 4122 UUIDv4 string without external dependencies.
 * @returns {string}
 */
export function generateUuidV4() {
  const cryptoObj = globalThis.crypto;
  if (cryptoObj && typeof cryptoObj.randomUUID === "function") {
    return cryptoObj.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (cryptoObj && typeof cryptoObj.getRandomValues === "function") {
    cryptoObj.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Resolve a declared surface against the runtime `location`.
 *
 * - Literal surfaces are returned unchanged.
 * - `"*"` resolves to the real page leaf / route (e.g. `/` -> `index.html`, `/gaps.html` -> `gaps.html`).
 * - If `location` is unavailable, `"*"` stays `"*"` rather than guessing.
 *
 * @param {string} declared
 * @param {{ pathname?: string } | null | undefined} [location]
 * @returns {string}
 */
export function resolveSurface(declared, location) {
  if (typeof declared !== "string" || declared.trim().length === 0) {
    return "*";
  }
  if (declared !== "*") {
    return declared;
  }
  if (!location || typeof location.pathname !== "string") {
    return "*";
  }

  const cleanPath = location.pathname.split("?")[0].split("#")[0];
  if (cleanPath === "" || cleanPath === "/") {
    return "index.html";
  }

  const trimmed = cleanPath.replace(/^\/+/, "");
  if (trimmed === "") {
    return "index.html";
  }
  if (trimmed.endsWith("/")) {
    return `${trimmed}index.html`;
  }
  return trimmed;
}

function normalizeDeclaredSurface(declared) {
  if (declared === "/") return "index.html";
  const trimmed = declared.replace(/^\/+/, "");
  if (trimmed === "") return "index.html";
  if (trimmed.endsWith("/")) return `${trimmed}index.html`;
  return trimmed;
}

function surfaceMatches(declared, location) {
  if (declared === "*") return true;
  if (!location || typeof location.pathname !== "string") return false;
  return resolveSurface("*", location) === normalizeDeclaredSurface(declared);
}

function clampPayloadValue(value) {
  if (value === null || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string") {
    return value.length > MAX_PAYLOAD_STRING_LENGTH
      ? value.slice(0, MAX_PAYLOAD_STRING_LENGTH)
      : value;
  }
  return undefined;
}

function readPropField(element, field) {
  if (!element) return undefined;
  if (ATTRIBUTE_PREFERRED_PROPS.has(field) && typeof element.getAttribute === "function") {
    const attrVal = element.getAttribute(field);
    if (attrVal !== null && attrVal !== undefined) {
      return attrVal;
    }
  }
  if (field in element && element[field] !== undefined) {
    return element[field];
  }
  if (typeof element.getAttribute === "function") {
    const attrVal = element.getAttribute(field);
    if (attrVal !== null) return attrVal;
  }
  return undefined;
}

function readDataField(element, field) {
  if (!element) return undefined;
  if (element.dataset) {
    if (Object.hasOwn(element.dataset, field) && element.dataset[field] !== undefined) {
      return element.dataset[field];
    }
    const camel = toCamelCase(field);
    if (Object.hasOwn(element.dataset, camel) && element.dataset[camel] !== undefined) {
      return element.dataset[camel];
    }
  }
  if (typeof element.getAttribute === "function") {
    const kebabAttr = element.getAttribute(`data-${toKebabCase(field)}`);
    if (kebabAttr !== null) return kebabAttr;
    const directAttr = element.getAttribute(`data-${field}`);
    if (directAttr !== null) return directAttr;
  }
  return undefined;
}

function extractPayload(trackable, element, onSanitizerDrop) {
  const payload = {};
  let propCount = 0;

  const tagName = String(element?.tagName ?? "").toUpperCase();
  const isFreeTextInput = tagName === "INPUT" || tagName === "TEXTAREA";
  const sanitizers = isPlainObject(trackable.sanitizers) ? trackable.sanitizers : null;

  const assignField = (field, rawValue) => {
    if (propCount >= MAX_PAYLOAD_PROPERTIES) return;
    let processed = rawValue;
    if (sanitizers && Object.hasOwn(sanitizers, field)) {
      const spec = sanitizers[field];
      processed = sanitizeValue(rawValue, spec);
      const specType = typeof spec === "string" ? spec : spec?.type;
      if (
        specType === "scrubText" &&
        processed === null &&
        typeof rawValue === "string" &&
        rawValue.trim().length > 0 &&
        typeof onSanitizerDrop === "function"
      ) {
        onSanitizerDrop({
          ctxId: trackable.ctxId,
          field,
          tagName,
          reason: "scrub-text-dropped"
        });
      }
    }
    const clamped = clampPayloadValue(processed);
    if (clamped !== undefined) {
      payload[field] = clamped;
      propCount += 1;
    }
  };

  if (Array.isArray(trackable.propFields)) {
    for (const field of trackable.propFields) {
      if (field === "value" && isFreeTextInput) {
        if (!sanitizers || !Object.hasOwn(sanitizers, "value")) {
          if (typeof onSanitizerDrop === "function") {
            onSanitizerDrop({
              ctxId: trackable.ctxId,
              field,
              tagName,
              reason: "unsanitized-free-text-value"
            });
          }
          continue;
        }
      }
      const raw = readPropField(element, field);
      assignField(field, raw);
    }
  }

  if (Array.isArray(trackable.dataFields)) {
    for (const field of trackable.dataFields) {
      const raw = readDataField(element, field);
      assignField(field, raw);
    }
  }

  return payload;
}

function extractCodePayload(trackable, data, onSanitizerDrop) {
  const payload = {};
  let propCount = 0;

  const sanitizers = isPlainObject(trackable.sanitizers) ? trackable.sanitizers : null;
  const source = isPlainObject(data) ? data : null;
  const fields = Array.isArray(trackable.dataFields) ? trackable.dataFields : DEFAULT_CODE_DATA_FIELDS;

  if (!source) {
    return payload;
  }

  for (const field of fields) {
    if (propCount >= MAX_PAYLOAD_PROPERTIES) break;
    if (!Object.hasOwn(source, field) || source[field] === undefined) continue;

    const raw = source[field];
    let processed;

    if (sanitizers && Object.hasOwn(sanitizers, field)) {
      const spec = sanitizers[field];
      processed = sanitizeValue(raw, spec);
      const specType = typeof spec === "string" ? spec : spec?.type;
      if (
        specType === "scrubText" &&
        processed === null &&
        typeof raw === "string" &&
        raw.trim().length > 0 &&
        typeof onSanitizerDrop === "function"
      ) {
        onSanitizerDrop({
          ctxId: trackable.ctxId,
          field,
          reason: "scrub-text-dropped"
        });
      }
    } else {
      if (typeof raw === "string") {
        const pii = detectPiiPattern(raw);
        if (pii.matched) {
          if (typeof onSanitizerDrop === "function") {
            onSanitizerDrop({
              ctxId: trackable.ctxId,
              field,
              reason: "pii-pattern-detected",
              pattern: pii.pattern
            });
          }
          continue;
        }
      }
      processed = raw;
    }

    const clamped = clampPayloadValue(processed);
    if (clamped !== undefined) {
      payload[field] = clamped;
      propCount += 1;
    }
  }

  return payload;
}

/**
 * Create a standalone, zero-dependency, privacy-first `trackables` collector.
 *
 * @param {object} config - `trackables-config` v2 configuration object
 * @param {object} [options]
 */
export function createCollector(config, options = {}) {
  const doc = options.document ?? (typeof globalThis.document !== "undefined" ? globalThis.document : null);
  const win = options.window ?? (typeof globalThis.window !== "undefined" ? globalThis.window : null);
  const storage = options.storage ?? (typeof globalThis.sessionStorage !== "undefined" ? globalThis.sessionStorage : null);
  const nowFn = options.now ?? (() => new Date());
  const uuidFn = options.generateId ?? generateUuidV4;
  const IntersectionObserverCtor =
    options.IntersectionObserver ??
    (typeof globalThis.IntersectionObserver !== "undefined" ? globalThis.IntersectionObserver : null);
  const MutationObserverCtor =
    options.MutationObserver ??
    (typeof globalThis.MutationObserver !== "undefined" ? globalThis.MutationObserver : null);
  const observeMutations = options.observeMutations ?? true;

  let currentLocation = options.location ?? win?.location ?? doc?.location ?? null;

  let transportFn = null;
  if (typeof options.transport === "function") {
    transportFn = options.transport;
  } else if (typeof options.endpoint === "string" && options.endpoint.trim().length > 0) {
    transportFn = createBeaconTransport(options.endpoint, {
      navigatorImpl: options.navigatorImpl,
      fetchImpl: options.fetchImpl,
      headers: options.headers
    });
  }

  let attached = false;
  let interacted = false;
  let cachedVisitId = undefined;
  let flushTimer = null;

  const queue = [];
  const accumulators = new Map();
  const trackablesById = new Map();
  const activeDomListeners = [];
  const activeInteractionListeners = [];
  const activeLifecycleListeners = [];
  const activeIntersectionObservers = [];
  let activeMutationObserver = null;
  let visibleBindings = [];

  function getLocation() {
    if (options.location !== undefined && currentLocation === options.location) {
      return currentLocation;
    }
    return currentLocation ?? win?.location ?? doc?.location ?? null;
  }

  function resolveVisitId() {
    const identity = config?.identity ?? {};
    const mode = identity.mode ?? "visit";
    const storageKey = identity.storageKey ?? DEFAULT_IDENTITY_STORAGE_KEY;

    if (mode === "none") {
      return null;
    }

    if (mode === "custom") {
      if (typeof options.getIdentity === "function") {
        const customId = options.getIdentity();
        if (typeof customId === "string" && UUID_V4_PATTERN.test(customId)) {
          return customId.toLowerCase();
        }
        if (
          customId !== null &&
          customId !== undefined &&
          typeof options.onSanitizerDrop === "function"
        ) {
          options.onSanitizerDrop({
            ctxId: "__identity__",
            field: "visitId",
            reason: "non-uuid-identity"
          });
        }
      }
      return null;
    }

    // mode === "visit"
    if (cachedVisitId !== undefined) {
      return cachedVisitId;
    }

    if (storage && typeof storage.getItem === "function") {
      try {
        const existing = storage.getItem(storageKey);
        if (typeof existing === "string" && UUID_V4_PATTERN.test(existing)) {
          cachedVisitId = existing.toLowerCase();
          return cachedVisitId;
        }
      } catch {
        // Storage unavailable in restricted browsing context; keep in-memory visitId
      }
    }

    const minted = uuidFn();
    cachedVisitId = minted;

    if (storage && typeof storage.setItem === "function") {
      try {
        storage.setItem(storageKey, minted);
      } catch {
        // Ignore storage quota/security errors
      }
    }

    return cachedVisitId;
  }

  function safeGetMeta(surface, context) {
    if (typeof options.getMeta !== "function") {
      return {};
    }
    try {
      const result = options.getMeta(surface, context);
      return isPlainObject(result) ? { ...result } : {};
    } catch {
      return {};
    }
  }

  function getFlushBatchSize() {
    return Number.isInteger(config?.flushBatchSize) && config.flushBatchSize >= 1
      ? config.flushBatchSize
      : DEFAULT_FLUSH_BATCH_SIZE;
  }

  function getFlushIntervalMs() {
    return Number.isInteger(config?.flushIntervalMs) && config.flushIntervalMs >= 0
      ? config.flushIntervalMs
      : DEFAULT_FLUSH_INTERVAL_MS;
  }

  function ensureAccumulator(trackable) {
    let acc = accumulators.get(trackable.ctxId);
    if (!acc) {
      acc = {
        ctxId: trackable.ctxId,
        policy: trackable.policy,
        cbs: trackable.cbs,
        count: 0,
        truncatedCount: 0,
        entries: trackable.policy === "count" ? null : []
      };
      accumulators.set(trackable.ctxId, acc);
    }
    return acc;
  }

  function recordObservation(trackable, element, observedAtOverride, codeData) {
    const loc = getLocation();
    const resolvedSurface = resolveSurface(trackable.surface, loc);
    const observedDate = observedAtOverride instanceof Date ? observedAtOverride : nowFn();
    const observedAt = observedDate.toISOString();
    const ts = nowFn().toISOString();

    const acc = ensureAccumulator(trackable);
    acc.count += 1;

    let payload;
    if (trackable.policy === "data") {
      payload =
        trackable.trigger === "code"
          ? extractCodePayload(trackable, codeData, options.onSanitizerDrop)
          : extractPayload(trackable, element, options.onSanitizerDrop);
    }

    if (trackable.policy !== "count") {
      const ringEntry =
        trackable.policy === "data"
          ? { observedAt, payload: { ...payload } }
          : { observedAt };

      if (trackable.cbs !== -1 && acc.entries.length >= trackable.cbs) {
        acc.entries.shift();
        acc.truncatedCount += 1;
      }
      acc.entries.push(ringEntry);
    }

    const record = {
      id: uuidFn(),
      ts,
      visitId: trackable.unlinkIdentity === true ? null : resolveVisitId(),
      surface: resolvedSurface,
      ctxId: trackable.ctxId,
      policy: trackable.policy,
      interacted,
      truncatedCount: acc.truncatedCount,
      observedAt,
      meta: safeGetMeta(resolvedSurface, {
        ctxId: trackable.ctxId,
        policy: trackable.policy,
        trigger: trackable.trigger
      })
    };

    // Privacy-by-construction: `payload` is physically omitted unless policy === "data".
    if (trackable.policy === "data") {
      record.payload = payload;
    }

    queue.push(record);

    if (typeof options.onEvent === "function") {
      options.onEvent(record);
    }

    if (transportFn && queue.length >= getFlushBatchSize()) {
      flush({ reason: "batch", maxBatches: 1 });
    }

    return record;
  }

  function markInteracted() {
    if (interacted) return;
    interacted = true;
    for (const { target, type, listener, opts } of activeInteractionListeners) {
      target.removeEventListener(type, listener, opts);
    }
    activeInteractionListeners.length = 0;
  }

  function bindInteractionListeners() {
    const target = win ?? doc;
    if (!target || typeof target.addEventListener !== "function") return;
    const opts = { capture: true, passive: true };
    for (const type of ["pointerdown", "keydown", "scroll"]) {
      target.addEventListener(type, markInteracted, opts);
      activeInteractionListeners.push({ target, type, listener: markInteracted, opts });
    }
  }

  function bindLifecycleListeners() {
    const pagehideTarget = win ?? doc;
    if (pagehideTarget && typeof pagehideTarget.addEventListener === "function") {
      const onPageHide = () => {
        flush({ reason: "pagehide" });
      };
      pagehideTarget.addEventListener("pagehide", onPageHide);
      activeLifecycleListeners.push({ target: pagehideTarget, type: "pagehide", listener: onPageHide });
    }

    if (doc && typeof doc.addEventListener === "function") {
      const onVisibilityChange = () => {
        if (doc.visibilityState === "hidden") {
          flush({ reason: "visibilitychange" });
        }
      };
      doc.addEventListener("visibilitychange", onVisibilityChange);
      activeLifecycleListeners.push({ target: doc, type: "visibilitychange", listener: onVisibilityChange });
    }
  }

  function scanVisibleTargets() {
    if (!doc || typeof doc.querySelectorAll !== "function") return;
    const loc = getLocation();
    for (const binding of visibleBindings) {
      if (!surfaceMatches(binding.trackable.surface, loc)) continue;
      let matches = [];
      try {
        matches = doc.querySelectorAll(binding.trackable.selector);
      } catch {
        continue;
      }
      for (const el of matches) {
        if (!binding.observed.has(el) && !binding.fired.has(el)) {
          binding.observed.add(el);
          binding.observer.observe(el);
        }
      }
    }
  }

  function bindVisibleTrackables(visibleTrackables) {
    if (visibleTrackables.length === 0 || !IntersectionObserverCtor || !doc) {
      return 0;
    }

    let boundCount = 0;
    visibleBindings = [];

    for (const trackable of visibleTrackables) {
      const observed = new WeakSet();
      const fired = new WeakSet();

      const observer = new IntersectionObserverCtor((entries) => {
        const loc = getLocation();
        if (!surfaceMatches(trackable.surface, loc)) return;
        for (const entry of entries) {
          if (entry && entry.isIntersecting && entry.target && !fired.has(entry.target)) {
            fired.add(entry.target);
            recordObservation(trackable, entry.target);
            if (typeof observer.unobserve === "function") {
              observer.unobserve(entry.target);
            }
          }
        }
      });

      activeIntersectionObservers.push(observer);
      visibleBindings.push({ trackable, observer, observed, fired });
      boundCount += 1;
    }

    scanVisibleTargets();

    if (observeMutations && MutationObserverCtor && (doc.documentElement || doc.body)) {
      const rootNode = doc.documentElement ?? doc.body;
      activeMutationObserver = new MutationObserverCtor(() => {
        scanVisibleTargets();
      });
      activeMutationObserver.observe(rootNode, { childList: true, subtree: true });
    }

    return boundCount;
  }

  function recordLoadTrackables() {
    const loc = getLocation();
    let count = 0;
    for (const trackable of config.trackables) {
      if (trackable.trigger === "load" && surfaceMatches(trackable.surface, loc)) {
        recordObservation(trackable, doc);
        count += 1;
      }
    }
    return count;
  }

  /**
   * Validate config (fail-closed) and attach DOM delegation, visibility, interaction,
   * timer, and lifecycle flush listeners.
   */
  function attach() {
    if (attached) {
      return {
        ok: true,
        bound: activeDomListeners.length + activeIntersectionObservers.length,
        delegatedListeners: activeDomListeners.length,
        visibleObservers: activeIntersectionObservers.length,
        loadRecorded: 0,
        errors: []
      };
    }

    const validation = validateConfig(config, options.validationOptions);
    if (!validation.valid) {
      return {
        ok: false,
        bound: 0,
        delegatedListeners: 0,
        visibleObservers: 0,
        loadRecorded: 0,
        errors: validation.errors
      };
    }

    attached = true;
    trackablesById.clear();

    for (const trackable of config.trackables) {
      ensureAccumulator(trackable);
      trackablesById.set(trackable.ctxId, trackable);
    }

    // Group `event` trackables by `(jsEvent, capture)` for single-listener document delegation
    const eventGroups = new Map();
    const visibleTrackables = [];

    for (const trackable of config.trackables) {
      if (trackable.trigger === "event") {
        const useCapture = NON_BUBBLING_EVENTS.has(trackable.jsEvent);
        const key = `${trackable.jsEvent}::${useCapture ? "1" : "0"}`;
        if (!eventGroups.has(key)) {
          eventGroups.set(key, { jsEvent: trackable.jsEvent, useCapture, trackables: [] });
        }
        eventGroups.get(key).trackables.push(trackable);
      } else if (trackable.trigger === "visible") {
        visibleTrackables.push(trackable);
      }
    }

    let delegatedListeners = 0;
    if (doc && typeof doc.addEventListener === "function") {
      for (const group of eventGroups.values()) {
        const listener = (event) => {
          const rawTarget = event?.target;
          const targetEl =
            rawTarget && typeof rawTarget.closest === "function"
              ? rawTarget
              : rawTarget?.parentElement && typeof rawTarget.parentElement.closest === "function"
                ? rawTarget.parentElement
                : null;
          if (!targetEl) return;

          const loc = getLocation();
          for (const trackable of group.trackables) {
            if (!surfaceMatches(trackable.surface, loc)) continue;
            let matched = null;
            try {
              matched = targetEl.closest(trackable.selector);
            } catch {
              matched = null;
            }
            if (matched) {
              recordObservation(trackable, matched);
            }
          }
        };

        const listenerOpts = { capture: group.useCapture };
        doc.addEventListener(group.jsEvent, listener, listenerOpts);
        activeDomListeners.push({
          target: doc,
          type: group.jsEvent,
          listener,
          opts: listenerOpts
        });
        delegatedListeners += 1;
      }
    }

    const visibleObservers = bindVisibleTrackables(visibleTrackables);
    bindInteractionListeners();
    bindLifecycleListeners();

    const intervalMs = getFlushIntervalMs();
    if (intervalMs > 0) {
      flushTimer = setInterval(() => {
        if (queue.length > 0 && transportFn) {
          flush({ reason: "interval" });
        }
      }, intervalMs);
      if (flushTimer && typeof flushTimer.unref === "function") {
        flushTimer.unref();
      }
    }

    // Record `load` trackables without binding any DOM listeners for them
    const loadRecorded = recordLoadTrackables();

    return {
      ok: true,
      bound: delegatedListeners + visibleObservers,
      delegatedListeners,
      visibleObservers,
      loadRecorded,
      errors: []
    };
  }

  /**
   * Detach all listeners, observers, and timers registered by this collector.
   */
  function detach() {
    for (const { target, type, listener, opts } of activeDomListeners) {
      target.removeEventListener(type, listener, opts);
    }
    activeDomListeners.length = 0;

    for (const { target, type, listener, opts } of activeInteractionListeners) {
      target.removeEventListener(type, listener, opts);
    }
    activeInteractionListeners.length = 0;

    for (const { target, type, listener } of activeLifecycleListeners) {
      target.removeEventListener(type, listener);
    }
    activeLifecycleListeners.length = 0;

    for (const observer of activeIntersectionObservers) {
      if (typeof observer.disconnect === "function") {
        observer.disconnect();
      }
    }
    activeIntersectionObservers.length = 0;
    visibleBindings = [];

    if (activeMutationObserver && typeof activeMutationObserver.disconnect === "function") {
      activeMutationObserver.disconnect();
    }
    activeMutationObserver = null;

    if (flushTimer !== null) {
      clearInterval(flushTimer);
      flushTimer = null;
    }

    attached = false;
    trackablesById.clear();
  }

  /**
   * Programmatically log a declared `trigger: "code"` trackable (e.g. from a `try/catch`
   * block or a cascaded multi-step navigation variable).
   *
   * Fails closed if the collector is not attached, `ctxId` is undeclared, or its trigger
   * is not `"code"`. Only fields declared in `dataFields` are extracted; unsanitized strings
   * are checked by the built-in PII-pattern drop guard (`onSanitizerDrop`).
   *
   * @param {string} ctxId
   * @param {Record<string, unknown>} [data]
   */
  function codeLog(ctxId, data) {
    if (!attached) {
      return { ok: false, reason: "not-attached" };
    }
    const trackable = trackablesById.get(ctxId);
    if (!trackable) {
      return { ok: false, reason: "unknown-ctx" };
    }
    if (trackable.trigger !== "code") {
      return { ok: false, reason: "not-code-trigger" };
    }
    if (!surfaceMatches(trackable.surface, getLocation())) {
      return { ok: false, reason: "surface-mismatch" };
    }
    const event = recordObservation(trackable, null, undefined, data);
    return { ok: true, event };
  }

  /**
   * Notify the collector of an SPA route transition.
   * Re-evaluates `load` trackables and re-scans `visible` elements for the new surface.
   *
   * @param {{ pathname?: string }} [nextLocation]
   */
  function notifyRouteChange(nextLocation) {
    if (nextLocation !== undefined) {
      currentLocation = nextLocation;
    }
    if (!attached) {
      return { loadRecorded: 0 };
    }

    for (const binding of visibleBindings) {
      binding.observed = new WeakSet();
      binding.fired = new WeakSet();
    }
    scanVisibleTargets();

    const loadRecorded = recordLoadTrackables();
    return { loadRecorded };
  }

  /**
   * Flush queued events via the configured transport in chunks of `flushBatchSize`.
   * If no transport/endpoint is configured, returns `{ sent: false, reason: "no-endpoint" }`
   * and does NOT clear the buffer.
   *
   * @param {{ reason?: string, maxBatches?: number }} [flushOptions]
   */
  function flush(flushOptions = {}) {
    if (!transportFn) {
      return { sent: false, reason: "no-endpoint", count: 0, buffered: queue.length };
    }
    if (queue.length === 0) {
      return { sent: false, reason: "empty", count: 0, buffered: 0 };
    }

    const batchSize = getFlushBatchSize();
    const maxBatches = flushOptions.maxBatches ?? Infinity;
    const reason = flushOptions.reason ?? "manual";
    const resolvedCurrentSurface = resolveSurface("*", getLocation());

    let sentCount = 0;
    let batchesSent = 0;

    const sendNextBatch = () => {
      if (queue.length === 0 || batchesSent >= maxBatches) {
        return { sent: sentCount > 0, count: sentCount, batches: batchesSent, buffered: queue.length };
      }

      const batch = queue.splice(0, batchSize);
      const context = {
        reason,
        schemaVersion: config.schemaVersion,
        configVersion: config.configVersion,
        surface: resolvedCurrentSurface,
        meta: safeGetMeta(resolvedCurrentSurface, { reason, batch: true })
      };

      let outcome;
      try {
        outcome = transportFn(batch, context);
      } catch (error) {
        queue.unshift(...batch);
        return { sent: sentCount > 0, reason: "transport-error", error, count: sentCount, buffered: queue.length };
      }

      const handleResult = (res) => {
        const ok = res === true || (res !== null && typeof res === "object" && res.ok !== false);
        if (!ok) {
          queue.unshift(...batch);
          return {
            sent: sentCount > 0,
            reason: res?.reason ?? "transport-rejected",
            count: sentCount,
            buffered: queue.length
          };
        }
        sentCount += batch.length;
        batchesSent += 1;
        return sendNextBatch();
      };

      if (outcome && typeof outcome.then === "function") {
        return outcome.then(handleResult, (error) => {
          queue.unshift(...batch);
          return {
            sent: sentCount > 0,
            reason: "transport-error",
            error,
            count: sentCount,
            buffered: queue.length
          };
        });
      }

      return handleResult(outcome);
    };

    return sendNextBatch();
  }

  /**
   * Return a copy of currently buffered (unflushed) events.
   */
  function getBuffer() {
    return queue.map((ev) => (typeof structuredClone === "function" ? structuredClone(ev) : JSON.parse(JSON.stringify(ev))));
  }

  /**
   * Return per-trackable ring-buffer and exact count statistics.
   */
  function getStats() {
    const stats = {};
    for (const [ctxId, acc] of accumulators.entries()) {
      stats[ctxId] = {
        ctxId: acc.ctxId,
        policy: acc.policy,
        cbs: acc.cbs,
        count: acc.count,
        truncatedCount: acc.truncatedCount,
        retainedCount: acc.entries === null ? 0 : acc.entries.length,
        entries: acc.entries === null ? null : acc.entries.map((entry) => ({ ...entry }))
      };
    }
    return stats;
  }

  return {
    attach,
    detach,
    flush,
    codeLog,
    notifyRouteChange,
    getBuffer,
    getStats,
    isAttached: () => attached,
    hasInteracted: () => interacted,
    getVisitId: () => resolveVisitId()
  };
}
