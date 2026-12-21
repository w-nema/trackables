import test from "node:test";
import assert from "node:assert/strict";
import {
  createBeaconTransport,
  createCollector,
  createConsoleTransport,
  createFetchTransport,
  createMemoryTransport,
  resolveSurface,
  validateEvent
} from "../src/index.js";
import { MockElement, createMockEnv } from "./helpers/mock-dom.js";

function sampleConfig(overrides = {}) {
  return {
    schemaVersion: 2,
    configVersion: "2.0",
    flushBatchSize: 20,
    flushIntervalMs: 0,
    identity: { mode: "visit", storageKey: "trackables.visitId" },
    trackables: [
      {
        ctxId: "ctx-page-view",
        surface: "*",
        trigger: "load",
        selector: "document",
        jsEvent: null,
        policy: "count",
        cbs: null
      },
      {
        ctxId: "ctx-nav-click",
        surface: "index.html",
        trigger: "event",
        selector: "nav .nav-links a",
        jsEvent: "click",
        policy: "data",
        propFields: ["href"],
        dataFields: ["navSection"],
        cbs: 32
      }
    ],
    ...overrides
  };
}

test("resolveSurface maps wildcard routes accurately and never guesses when location is unavailable", () => {
  assert.equal(resolveSurface("*", { pathname: "/" }), "index.html");
  assert.equal(resolveSurface("*", { pathname: "" }), "index.html");
  assert.equal(resolveSurface("*", { pathname: "/gaps.html" }), "gaps.html");
  assert.equal(resolveSurface("*", { pathname: "/docs/" }), "docs/index.html");
  assert.equal(resolveSurface("*", { pathname: "/app/settings?tab=1#top" }), "app/settings");
  assert.equal(resolveSurface("*", null), "*");
  assert.equal(resolveSurface("*", undefined), "*");
  assert.equal(resolveSurface("custom-surface", { pathname: "/other.html" }), "custom-surface");
});

test("fail-closed attach() binds zero listeners when any trackable is invalid", () => {
  const env = createMockEnv("/");
  const badConfig = sampleConfig();
  badConfig.trackables.push({
    ctxId: "ctx-broken-event",
    surface: "*",
    trigger: "event",
    selector: ".btn",
    jsEvent: null,
    policy: "count",
    cbs: null
  });

  const collector = createCollector(badConfig, {
    document: env.doc,
    window: env.win,
    storage: env.storage
  });

  const res = collector.attach();
  assert.equal(res.ok, false);
  assert.equal(res.bound, 0);
  assert.ok(res.errors.length > 0);
  assert.equal(env.doc.listeners.length, 0);
  assert.equal(env.win.listeners.length, 0);
  assert.equal(collector.getBuffer().length, 0);
});

test("load trigger records once on attach with zero DOM listeners and re-records on SPA notifyRouteChange()", () => {
  const env = createMockEnv("/");
  const transport = createMemoryTransport();

  const collector = createCollector(
    sampleConfig({
      trackables: [
        {
          ctxId: "ctx-page-view",
          surface: "*",
          trigger: "load",
          selector: "document",
          jsEvent: null,
          policy: "count",
          cbs: null
        }
      ]
    }),
    {
      document: env.doc,
      window: env.win,
      storage: env.storage,
      transport
    }
  );

  const attachRes = collector.attach();
  assert.equal(attachRes.ok, true);
  assert.equal(attachRes.bound, 0);
  assert.equal(attachRes.loadRecorded, 1);

  collector.notifyRouteChange({ pathname: "/gaps.html" });
  collector.flush();

  assert.equal(transport.events.length, 2);
  assert.equal(transport.events[0].surface, "index.html");
  assert.equal(transport.events[1].surface, "gaps.html");
  assert.equal(Object.hasOwn(transport.events[0], "payload"), false);
  assert.equal(validateEvent(transport.events[0]).valid, true);
  assert.equal(validateEvent(transport.events[1]).valid, true);

  collector.detach();
});

test("document-level event delegation captures dynamic DOM elements and nested targets", () => {
  const env = createMockEnv("/");
  const transport = createMemoryTransport();

  const collector = createCollector(sampleConfig(), {
    document: env.doc,
    window: env.win,
    storage: env.storage,
    transport
  });
  assert.equal(collector.attach().ok, true);

  // Dynamically insert elements AFTER attach()
  const nav = new MockElement("nav");
  const links = new MockElement("div", { classes: ["nav-links"] });
  const link = new MockElement("a", {
    attrs: { href: "gaps.html" },
    dataset: { navSection: "header" }
  });
  const span = new MockElement("span");
  nav.appendChild(links);
  links.appendChild(link);
  link.appendChild(span);
  env.doc.body.appendChild(nav);

  // Click inner <span> — closest("nav .nav-links a") resolves to <a>
  env.doc.dispatchEvent({ type: "click", target: span });
  collector.flush();

  const clickEvents = transport.events.filter((e) => e.ctxId === "ctx-nav-click");
  assert.equal(clickEvents.length, 1);
  assert.deepEqual(clickEvents[0].payload, { href: "gaps.html", navSection: "header" });
  assert.equal(validateEvent(clickEvents[0]).valid, true);

  collector.detach();
});

test("non-bubbling events (submit, focus, blur, invalid) bind with capture: true", () => {
  const env = createMockEnv("/");
  const collector = createCollector(
    sampleConfig({
      trackables: [
        {
          ctxId: "ctx-form-submit",
          surface: "*",
          trigger: "event",
          selector: "form.signup",
          jsEvent: "submit",
          policy: "count",
          cbs: null
        },
        {
          ctxId: "ctx-input-focus",
          surface: "*",
          trigger: "event",
          selector: "input.email",
          jsEvent: "focus",
          policy: "count",
          cbs: null
        }
      ]
    }),
    { document: env.doc, window: env.win, storage: env.storage }
  );

  assert.equal(collector.attach().ok, true);
  const submitListener = env.doc.listeners.find((l) => l.type === "submit");
  const focusListener = env.doc.listeners.find((l) => l.type === "focus");
  assert.equal(submitListener?.capture, true);
  assert.equal(focusListener?.capture, true);

  collector.detach();
});

test("visible trigger observes initial and dynamically mutated elements via IntersectionObserver + MutationObserver", () => {
  const env = createMockEnv("/");
  const transport = createMemoryTransport();

  const collector = createCollector(
    sampleConfig({
      trackables: [
        {
          ctxId: "ctx-card-visible",
          surface: "*",
          trigger: "visible",
          selector: ".promo-card",
          jsEvent: null,
          policy: "timestamp",
          cbs: 10
        }
      ]
    }),
    {
      document: env.doc,
      window: env.win,
      storage: env.storage,
      IntersectionObserver: env.IntersectionObserver,
      MutationObserver: env.MutationObserver,
      transport
    }
  );

  const attachRes = collector.attach();
  assert.equal(attachRes.ok, true);
  assert.equal(attachRes.visibleObservers, 1);

  // Dynamically add a card and trigger MutationObserver
  const card = new MockElement("div", { classes: ["promo-card"] });
  env.doc.body.appendChild(card);
  env.mutationObservers[0].trigger();

  assert.equal(env.intersectionObservers[0].observed.has(card), true);

  // Trigger intersection twice — should record once per surface visit
  env.intersectionObservers[0].trigger([{ isIntersecting: true, target: card }]);
  env.intersectionObservers[0].trigger([{ isIntersecting: true, target: card }]);
  collector.flush();

  assert.equal(transport.events.length, 1);
  assert.equal(transport.events[0].ctxId, "ctx-card-visible");
  assert.equal(Object.hasOwn(transport.events[0], "payload"), false);
  assert.equal(validateEvent(transport.events[0]).valid, true);

  collector.detach();
  assert.equal(env.intersectionObservers[0].disconnected, true);
  assert.equal(env.mutationObservers[0].disconnected, true);
});

test("runtime drops raw <input>/<textarea> .value when no sanitizer is declared even on generic class selector", () => {
  const env = createMockEnv("/");
  const drops = [];
  const transport = createMemoryTransport();

  const collector = createCollector(
    sampleConfig({
      trackables: [
        {
          ctxId: "ctx-generic-field",
          surface: "*",
          trigger: "event",
          selector: ".user-field",
          jsEvent: "change",
          policy: "data",
          propFields: ["value", "name"],
          cbs: 10
        }
      ]
    }),
    {
      document: env.doc,
      window: env.win,
      storage: env.storage,
      transport,
      onSanitizerDrop: (info) => drops.push(info)
    }
  );

  assert.equal(collector.attach().ok, true);
  const input = new MockElement("input", {
    classes: ["user-field"],
    props: { name: "search", value: "secret-pii@example.com" }
  });
  env.doc.body.appendChild(input);

  env.doc.dispatchEvent({ type: "change", target: input });
  collector.flush();

  assert.equal(drops.length, 1);
  assert.equal(drops[0].field, "value");
  assert.equal(transport.events.length, 1);
  assert.deepEqual(transport.events[0].payload, { name: "search" });
  assert.equal(Object.hasOwn(transport.events[0].payload, "value"), false);

  collector.detach();
});

test("per-trackable cbs ring buffer caps retained entries, evicts oldest, keeps exact count, and tracks truncatedCount", () => {
  const env = createMockEnv("/");
  const transport = createMemoryTransport();

  const collector = createCollector(
    sampleConfig({
      flushBatchSize: 100,
      trackables: [
        {
          ctxId: "ctx-btn",
          surface: "*",
          trigger: "event",
          selector: "button.act",
          jsEvent: "click",
          policy: "data",
          dataFields: ["step"],
          cbs: 3
        }
      ]
    }),
    {
      document: env.doc,
      window: env.win,
      storage: env.storage,
      transport
    }
  );

  assert.equal(collector.attach().ok, true);

  for (let i = 1; i <= 5; i++) {
    const btn = new MockElement("button", { classes: ["act"], dataset: { step: String(i) } });
    env.doc.dispatchEvent({ type: "click", target: btn });
  }

  const stats = collector.getStats()["ctx-btn"];
  assert.equal(stats.count, 5);
  assert.equal(stats.retainedCount, 3);
  assert.equal(stats.truncatedCount, 2);
  assert.deepEqual(
    stats.entries.map((e) => e.payload.step),
    ["3", "4", "5"]
  );

  collector.flush();
  assert.deepEqual(
    transport.events.map((e) => e.truncatedCount),
    [0, 0, 0, 1, 2]
  );

  collector.detach();
});

test("interacted starts false and flips true on first pointerdown, keydown, or scroll", () => {
  const env = createMockEnv("/");
  const transport = createMemoryTransport();

  const collector = createCollector(sampleConfig(), {
    document: env.doc,
    window: env.win,
    storage: env.storage,
    transport
  });

  assert.equal(collector.attach().ok, true);
  assert.equal(collector.hasInteracted(), false);

  // Initial load event has interacted: false
  const initialBuf = collector.getBuffer();
  assert.equal(initialBuf[0].interacted, false);

  // Trigger keydown -> flips interacted to true
  env.win.dispatchEvent({ type: "keydown" });
  assert.equal(collector.hasInteracted(), true);

  // Subsequent route load carries interacted: true
  collector.notifyRouteChange({ pathname: "/about.html" });
  collector.flush();

  assert.equal(transport.events[0].interacted, false);
  assert.equal(transport.events[1].interacted, true);

  collector.detach();
});

test("flush without endpoint returns no-endpoint and preserves the buffer", () => {
  const env = createMockEnv("/");
  const collector = createCollector(sampleConfig(), {
    document: env.doc,
    window: env.win,
    storage: env.storage
  });

  assert.equal(collector.attach().ok, true);
  assert.equal(collector.getBuffer().length, 1);

  const res = collector.flush();
  assert.equal(res.sent, false);
  assert.equal(res.reason, "no-endpoint");
  assert.equal(collector.getBuffer().length, 1);

  collector.detach();
});

test("pagehide and visibilitychange (hidden) flush buffered events automatically", () => {
  const env = createMockEnv("/");
  const transport = createMemoryTransport();

  const collector = createCollector(sampleConfig(), {
    document: env.doc,
    window: env.win,
    storage: env.storage,
    transport
  });

  assert.equal(collector.attach().ok, true);
  assert.equal(transport.events.length, 0);

  // pagehide triggers flush
  env.win.dispatchEvent({ type: "pagehide" });
  assert.equal(transport.events.length, 1);
  assert.equal(transport.batches[0].context.reason, "pagehide");

  // Record another route change and trigger visibilitychange hidden
  collector.notifyRouteChange({ pathname: "/docs.html" });
  env.doc.visibilityState = "hidden";
  env.doc.dispatchEvent({ type: "visibilitychange" });

  assert.equal(transport.events.length, 2);
  assert.equal(transport.batches[1].context.reason, "visibilitychange");

  collector.detach();
});

test("identity modes (visit, none, custom) and getMeta pass-through work cleanly", () => {
  const env = createMockEnv("/");

  // 1. visit mode uses configured storageKey
  const cVisit = createCollector(
    sampleConfig({ identity: { mode: "visit", storageKey: "app.session.vid" } }),
    {
      document: env.doc,
      window: env.win,
      storage: env.storage,
      getMeta: (surface) => ({ appRelease: "1.4.0", surfaceTag: surface })
    }
  );
  cVisit.attach();
  const visitEv = cVisit.getBuffer()[0];
  assert.equal(typeof visitEv.visitId, "string");
  assert.equal(env.storage.getItem("app.session.vid"), visitEv.visitId);
  assert.deepEqual(visitEv.meta, { appRelease: "1.4.0", surfaceTag: "index.html" });
  cVisit.detach();

  // 2. none mode emits visitId: null
  const cNone = createCollector(
    sampleConfig({ identity: { mode: "none" } }),
    { document: env.doc, window: env.win, storage: env.storage }
  );
  cNone.attach();
  assert.equal(cNone.getBuffer()[0].visitId, null);
  cNone.detach();

  // 3. custom mode accepts valid UUIDv4 from host getIdentity()
  const hostUuid = "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d";
  const cCustom = createCollector(
    sampleConfig({ identity: { mode: "custom" } }),
    {
      document: env.doc,
      window: env.win,
      storage: env.storage,
      getIdentity: () => hostUuid.toUpperCase()
    }
  );
  cCustom.attach();
  assert.equal(cCustom.getBuffer()[0].visitId, hostUuid);
  cCustom.detach();

  // 4. custom mode rejects non-UUIDv4 values (e.g. emails or numeric IDs) fail-closed to null
  const identityDrops = [];
  const cBadCustom = createCollector(
    sampleConfig({ identity: { mode: "custom" } }),
    {
      document: env.doc,
      window: env.win,
      storage: env.storage,
      getIdentity: () => "alice@example.com",
      onSanitizerDrop: (info) => identityDrops.push(info)
    }
  );
  cBadCustom.attach();
  assert.equal(cBadCustom.getBuffer()[0].visitId, null);
  assert.equal(identityDrops.length, 1);
  assert.equal(identityDrops[0].reason, "non-uuid-identity");
  assert.equal(identityDrops[0].field, "visitId");
  cBadCustom.detach();

  // 5. tampered non-UUID in sessionStorage is ignored and replaced with a fresh UUIDv4
  env.storage.setItem("app.tampered.vid", "not-a-uuid-email@example.com");
  const cTampered = createCollector(
    sampleConfig({ identity: { mode: "visit", storageKey: "app.tampered.vid" } }),
    { document: env.doc, window: env.win, storage: env.storage }
  );
  cTampered.attach();
  const minted = cTampered.getBuffer()[0].visitId;
  assert.notEqual(minted, "not-a-uuid-email@example.com");
  assert.equal(validateEvent(cTampered.getBuffer()[0]).valid, true);
  cTampered.detach();
});

test("built-in fetch, beacon, and console transports honor privacy flags and fallback", async () => {
  const fetchCalls = [];
  const mockFetch = async (url, init) => {
    fetchCalls.push({ url, init });
    return { ok: true, status: 202 };
  };

  const fetchTransport = createFetchTransport("https://telemetry.example.com/ingest", {
    fetchImpl: mockFetch
  });
  const fRes = await fetchTransport([{ id: "1" }], { schemaVersion: 2, configVersion: "2.0" });
  assert.equal(fRes.ok, true);
  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0].init.keepalive, true);
  assert.equal(fetchCalls[0].init.credentials, "omit");
  assert.equal(fetchCalls[0].init.referrerPolicy, "no-referrer");

  // Beacon fallback to fetch when sendBeacon returns false
  const beaconTransport = createBeaconTransport("https://telemetry.example.com/ingest", {
    navigatorImpl: { sendBeacon: () => false },
    fetchImpl: mockFetch
  });
  const bRes = await beaconTransport([{ id: "2" }], { schemaVersion: 2 });
  assert.equal(bRes.ok, true);
  assert.equal(fetchCalls.length, 2);

  // Console transport
  const logs = [];
  const consoleTransport = createConsoleTransport({ info: (...args) => logs.push(args) });
  assert.equal(consoleTransport([{ id: "3" }], { reason: "manual" }).ok, true);
  assert.equal(logs.length, 1);
});

test("flushBatchSize auto-flushes in chunks and transport failures preserve the buffer for retry", () => {
  const env = createMockEnv("/");
  let shouldFail = true;
  const received = [];

  const flakyTransport = (batch) => {
    if (shouldFail) {
      return { ok: false, reason: "offline" };
    }
    received.push(batch.map((e) => e.ctxId));
    return { ok: true };
  };

  const collector = createCollector(
    sampleConfig({
      flushBatchSize: 2,
      flushIntervalMs: 0,
      trackables: [
        {
          ctxId: "ctx-click",
          surface: "*",
          trigger: "event",
          selector: "button.b",
          jsEvent: "click",
          policy: "count",
          cbs: null
        }
      ]
    }),
    {
      document: env.doc,
      window: env.win,
      storage: env.storage,
      transport: flakyTransport
    }
  );

  assert.equal(collector.attach().ok, true);
  const btn = new MockElement("button", { classes: ["b"] });

  // First 2 clicks trigger batch flush while transport is failing -> events must remain buffered
  env.doc.dispatchEvent({ type: "click", target: btn });
  env.doc.dispatchEvent({ type: "click", target: btn });
  assert.equal(received.length, 0);
  assert.equal(collector.getBuffer().length, 2);

  // Third click with healthy transport -> flushes batch of 2, leaving 1 buffered
  shouldFail = false;
  env.doc.dispatchEvent({ type: "click", target: btn });
  assert.equal(received.length, 1);
  assert.equal(received[0].length, 2);
  assert.equal(collector.getBuffer().length, 1);

  // Manual flush drains remaining 1
  const manual = collector.flush();
  assert.equal(manual.sent, true);
  assert.equal(manual.count, 1);
  assert.equal(collector.getBuffer().length, 0);

  collector.detach();
});

test("collector.codeLog() supports try/catch error state, cascaded paths, PII-pattern dropping, and fail-closed rejection", () => {
  const env = createMockEnv("/");
  const transport = createMemoryTransport();
  const drops = [];

  const collector = createCollector(
    sampleConfig({
      trackables: [
        {
          ctxId: "ctx-page-view",
          surface: "*",
          trigger: "load",
          selector: "document",
          jsEvent: null,
          policy: "count",
          cbs: null
        },
        {
          ctxId: "ctx-app-error",
          surface: "*",
          trigger: "code",
          selector: null,
          jsEvent: null,
          policy: "data",
          dataFields: ["errorCode", "step", "retryCount"],
          sanitizers: {
            errorCode: {
              type: "allowlist",
              values: ["TIMEOUT", "VALIDATION"],
              fallback: "__other__"
            }
          },
          cbs: 2
        },
        {
          ctxId: "ctx-session-path",
          surface: "*",
          trigger: "code",
          selector: null,
          jsEvent: null,
          policy: "data",
          dataFields: ["path", "depth"],
          cbs: 5
        },
        {
          ctxId: "ctx-retry-count",
          surface: "*",
          trigger: "code",
          selector: null,
          jsEvent: null,
          policy: "count",
          cbs: null
        },
        {
          ctxId: "ctx-code-default-fields",
          surface: "*",
          trigger: "code",
          selector: null,
          jsEvent: null,
          policy: "data",
          cbs: 5
        }
      ]
    }),
    {
      document: env.doc,
      window: env.win,
      storage: env.storage,
      transport,
      onSanitizerDrop: (info) => drops.push(info)
    }
  );

  // Fail-closed before attach()
  assert.deepEqual(collector.codeLog("ctx-app-error", { errorCode: "TIMEOUT" }), {
    ok: false,
    reason: "not-attached"
  });

  const attachRes = collector.attach();
  assert.equal(attachRes.ok, true);
  assert.equal(attachRes.bound, 0); // load + code bind zero DOM listeners

  // Fail-closed on undeclared ctxId or non-code trackable
  assert.deepEqual(collector.codeLog("ctx-does-not-exist", {}), { ok: false, reason: "unknown-ctx" });
  assert.deepEqual(collector.codeLog("ctx-page-view", {}), { ok: false, reason: "not-code-trigger" });

  // 1) try/catch state: strips undeclared keys & applies allowlist sanitizer
  const errRes = collector.codeLog("ctx-app-error", {
    errorCode: "TIMEOUT",
    step: 2,
    retryCount: 1,
    secretToken: "must-not-appear"
  });
  assert.equal(errRes.ok, true);
  assert.deepEqual(errRes.event.payload, { errorCode: "TIMEOUT", step: 2, retryCount: 1 });
  assert.equal(validateEvent(errRes.event).valid, true);

  // Overflow cbs: 2 -> truncatedCount increments
  collector.codeLog("ctx-app-error", { errorCode: "VALIDATION", step: 3, retryCount: 2 });
  const thirdErr = collector.codeLog("ctx-app-error", { errorCode: "WEIRD_ERR", step: 4, retryCount: 3 });
  assert.equal(thirdErr.event.payload.errorCode, "__other__");
  assert.equal(thirdErr.event.truncatedCount, 1);

  // 2) Cascaded session path: clean path passes; email inside unsanitized path is dropped by PII guard
  const cleanPath = collector.codeLog("ctx-session-path", {
    path: "index.html > pricing > checkout",
    depth: 3
  });
  assert.deepEqual(cleanPath.event.payload, { path: "index.html > pricing > checkout", depth: 3 });

  const leakyPath = collector.codeLog("ctx-session-path", {
    path: "index.html > /users/alice@example.com/settings",
    depth: 2
  });
  assert.equal(leakyPath.ok, true);
  assert.deepEqual(leakyPath.event.payload, { depth: 2 });
  assert.equal(Object.hasOwn(leakyPath.event.payload, "path"), false);
  assert.equal(drops.length, 1);
  assert.equal(drops[0].reason, "pii-pattern-detected");
  assert.equal(drops[0].pattern, "email");

  // 3) policy: "count" on trigger: "code" physically omits payload even if data is passed
  const countRes = collector.codeLog("ctx-retry-count", { ignored: "value" });
  assert.equal(countRes.ok, true);
  assert.equal(Object.hasOwn(countRes.event, "payload"), false);
  assert.equal(validateEvent(countRes.event).valid, true);

  // 4) Omitting dataFields on trigger: "code", policy: "data" defaults to ["module", "fn"]
  const defaultFieldsRes = collector.codeLog("ctx-code-default-fields", {
    module: "checkout.js",
    fn: "submitOrder",
    extraKey: "stripped"
  });
  assert.equal(defaultFieldsRes.ok, true);
  assert.deepEqual(defaultFieldsRes.event.payload, { module: "checkout.js", fn: "submitOrder" });
  assert.equal(validateEvent(defaultFieldsRes.event).valid, true);

  collector.detach();
});

test("unlinkIdentity: true forces visitId: null per trackable and scrubText drops PII with onSanitizerDrop", () => {
  const env = createMockEnv("/search.html");
  const drops = [];
  const transport = createMemoryTransport();

  const collector = createCollector(
    sampleConfig({
      identity: { mode: "visit", storageKey: "trackables.visitId" },
      trackables: [
        {
          ctxId: "ctx-page-view",
          surface: "*",
          trigger: "load",
          selector: "document",
          jsEvent: null,
          policy: "count",
          cbs: null
        },
        {
          ctxId: "ctx-search-zero-hit",
          surface: "search.html",
          trigger: "code",
          selector: null,
          jsEvent: null,
          policy: "data",
          dataFields: ["phrase"],
          sanitizers: {
            phrase: { type: "scrubText", maxTokens: 4, dropDigits: true }
          },
          unlinkIdentity: true,
          cbs: 16
        }
      ]
    }),
    {
      document: env.doc,
      window: env.win,
      storage: env.storage,
      transport,
      onSanitizerDrop: (info) => drops.push(info)
    }
  );

  assert.equal(collector.attach().ok, true);
  const visitId = collector.getVisitId();
  assert.equal(typeof visitId, "string");

  // Regular trackable carries the visitId
  const loadEvent = collector.getBuffer()[0];
  assert.equal(loadEvent.ctxId, "ctx-page-view");
  assert.equal(loadEvent.visitId, visitId);

  // Unlinked trackable forces visitId: null while scrubbing semantic text
  const okRes = collector.codeLog("ctx-search-zero-hit", {
    phrase: "How to pin Python notebooks 2026?"
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.event.visitId, null);
  assert.deepEqual(okRes.event.payload, { phrase: "how to pin python" });
  assert.equal(validateEvent(okRes.event).valid, true);
  assert.equal(drops.length, 0);

  // PII input returns null and fires onSanitizerDrop
  const piiRes = collector.codeLog("ctx-search-zero-hit", {
    phrase: "contact alice@example.com"
  });
  assert.equal(piiRes.ok, true);
  assert.equal(piiRes.event.visitId, null);
  assert.deepEqual(piiRes.event.payload, { phrase: null });
  assert.equal(drops.length, 1);
  assert.equal(drops[0].reason, "scrub-text-dropped");

  collector.detach();
});


