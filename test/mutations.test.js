/**
 * Mutation self-test suite for `trackables` Core.
 *
 * Proves that every schema check, selector linter rule, and runtime invariant actually fires
 * when mutated — preventing silent false-green checks.
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createCollector,
  createMemoryTransport,
  resolveSurface,
  validateConfig,
  validateEvent
} from "../src/index.js";
import { lintTrackables } from "../src/linter.js";
import { MockElement, createMockEnv } from "./helpers/mock-dom.js";

function baselineConfig() {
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
        cbs: 3
      },
      {
        ctxId: "ctx-hero-visible",
        surface: "index.html",
        trigger: "visible",
        selector: "#hero-banner",
        jsEvent: null,
        policy: "timestamp",
        cbs: 2
      },
      {
        ctxId: "ctx-search-input",
        surface: "index.html",
        trigger: "event",
        selector: "input#search-query",
        jsEvent: "change",
        policy: "data",
        propFields: ["value"],
        sanitizers: { value: "lengthBucket" },
        cbs: 4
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
      }
    ]
  };
}

function baselineHtml() {
  return {
    "index.html": `<!doctype html>
      <html>
        <body>
          <nav><div class="nav-links"><a href="about.html">About</a></div></nav>
          <section id="hero-banner" class="hero">Welcome</section>
          <input id="search-query" type="search" />
        </body>
      </html>`,
    "about.html": `<!doctype html><html><body><h1>About</h1></body></html>`
  };
}

function runWithTempSite(files, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trackables-mut-"));
  try {
    for (const [rel, content] of Object.entries(files)) {
      const full = path.join(dir, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content, "utf8");
    }
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Runtime invariant verifier used as the oracle for both the clean baseline
 * and intentionally mutated runtime behaviors.
 */
function assertRuntimeInvariants({ collectorFactory, resolveSurfaceFn }) {
  // 1. Unresolved "*" surface check
  assert.equal(resolveSurfaceFn("*", { pathname: "/" }), "index.html");
  assert.equal(resolveSurfaceFn("*", { pathname: "/gaps.html" }), "gaps.html");
  assert.equal(resolveSurfaceFn("*", null), "*");

  // 2. Clean run with memory transport
  const env = createMockEnv("/");
  const transport = createMemoryTransport();
  const collector = collectorFactory(baselineConfig(), {
    document: env.doc,
    window: env.win,
    storage: env.storage,
    IntersectionObserver: env.IntersectionObserver,
    MutationObserver: env.MutationObserver,
    transport
  });

  const attachRes = collector.attach();
  assert.equal(attachRes.ok, true);

  // Trigger 5 clicks on nav link (cbs = 3 -> truncatedCount must reach 2)
  const nav = new MockElement("nav");
  const links = new MockElement("div", { classes: ["nav-links"] });
  const a = new MockElement("a", { attrs: { href: "about.html" } });
  nav.appendChild(links);
  links.appendChild(a);
  env.doc.body.appendChild(nav);

  for (let i = 0; i < 5; i++) {
    env.doc.dispatchEvent({ type: "click", target: a });
  }

  const navStats = collector.getStats()["ctx-nav-click"];
  assert.equal(navStats.count, 5, "exact total count must remain unbounded");
  assert.equal(navStats.retainedCount, 3, "ring buffer must cap at cbs");
  assert.equal(navStats.truncatedCount, 2, "truncatedCount must increment on eviction");

  // Trigger pagehide -> MUST flush buffered events
  assert.equal(transport.events.length, 0);
  env.win.dispatchEvent({ type: "pagehide" });
  assert.equal(transport.events.length, 6, "pagehide must flush all buffered events");

  // Validate every emitted record (catches payload leak on count/timestamp!)
  for (const ev of transport.events) {
    const evRes = validateEvent(ev);
    assert.equal(evRes.valid, true, `Invalid emitted event: ${JSON.stringify(evRes.errors)}`);
    if (ev.policy === "count" || ev.policy === "timestamp") {
      assert.equal(Object.hasOwn(ev, "payload"), false, "payload must be physically omitted");
    }
  }

  collector.detach();
}

test("baseline passes all config, linter, and runtime invariants before mutations", () => {
  runWithTempSite(baselineHtml(), (siteRoot) => {
    const lintRes = lintTrackables({ config: baselineConfig(), siteRoot });
    assert.equal(lintRes.ok, true, JSON.stringify(lintRes.errors));
  });

  assertRuntimeInvariants({
    collectorFactory: createCollector,
    resolveSurfaceFn: resolveSurface
  });
});

test("config & linter mutations: every single fault is caught", () => {
  const mutations = [
    {
      name: "payload leak in config: propFields added to count policy",
      mutateConfig: (cfg) => {
        cfg.trackables[0].propFields = ["href"];
      },
      expectedCode: "FORBIDDEN_PROP_FIELDS"
    },
    {
      name: "payload leak in config: dataFields added to timestamp policy",
      mutateConfig: (cfg) => {
        cfg.trackables[2].dataFields = ["bannerId"];
      },
      expectedCode: "FORBIDDEN_DATA_FIELDS"
    },
    {
      name: "bad trigger: unknown trigger name",
      mutateConfig: (cfg) => {
        cfg.trackables[0].trigger = "hover";
      },
      expectedCode: "INVALID_TRIGGER"
    },
    {
      name: "bad trigger: load trackable with CSS selector instead of document",
      mutateConfig: (cfg) => {
        cfg.trackables[0].selector = "main";
      },
      expectedCode: "INVALID_LOAD_SELECTOR"
    },
    {
      name: "missing jsEvent: event trackable with jsEvent = null",
      mutateConfig: (cfg) => {
        cfg.trackables[1].jsEvent = null;
      },
      expectedCode: "MISSING_JS_EVENT"
    },
    {
      name: "missing jsEvent: event trackable with empty jsEvent",
      mutateConfig: (cfg) => {
        cfg.trackables[1].jsEvent = "";
      },
      expectedCode: "MISSING_JS_EVENT"
    },
    {
      name: "forbidden jsEvent on visible trackable",
      mutateConfig: (cfg) => {
        cfg.trackables[2].jsEvent = "scroll";
      },
      expectedCode: "FORBIDDEN_JS_EVENT"
    },
    {
      name: "invalid cbs: non-null cbs on count trackable",
      mutateConfig: (cfg) => {
        cfg.trackables[0].cbs = 10;
      },
      expectedCode: "INVALID_COUNT_CBS"
    },
    {
      name: "invalid cbs: null cbs on data trackable",
      mutateConfig: (cfg) => {
        cfg.trackables[1].cbs = null;
      },
      expectedCode: "INVALID_CBS"
    },
    {
      name: "invalid cbs: 0 on timestamp trackable",
      mutateConfig: (cfg) => {
        cfg.trackables[2].cbs = 0;
      },
      expectedCode: "INVALID_CBS"
    },
    {
      name: "unsanitized free-text input .value",
      mutateConfig: (cfg) => {
        delete cfg.trackables[3].sanitizers;
      },
      expectedCode: "UNSANITIZED_INPUT_VALUE"
    },
    {
      name: "duplicate ctxId",
      mutateConfig: (cfg) => {
        cfg.trackables[2].ctxId = cfg.trackables[1].ctxId;
      },
      expectedCode: "DUPLICATE_CTX_ID"
    },
    {
      name: "additionalProperties violation",
      mutateConfig: (cfg) => {
        cfg.trackables[0].unexpectedKey = "boom";
      },
      expectedCode: "ADDITIONAL_PROPERTY"
    },
    {
      name: "missing literal surface in siteRoot",
      mutateConfig: (cfg) => {
        cfg.trackables[1].surface = "deleted-page.html";
      },
      expectedCode: "MISSING_SURFACE"
    },
    {
      name: "dead .class selector token in HTML",
      mutateHtml: (html) => {
        html["index.html"] = html["index.html"].replace("nav-links", "renamed-links");
      },
      expectedCode: "DEAD_SELECTOR_CLASS"
    },
    {
      name: "dead #id selector token in HTML",
      mutateHtml: (html) => {
        html["index.html"] = html["index.html"].replace("hero-banner", "hero-v2");
      },
      expectedCode: "DEAD_SELECTOR_ID"
    },
    {
      name: "code trigger with non-null selector",
      mutateConfig: (cfg) => {
        cfg.trackables[4].selector = "body";
      },
      expectedCode: "INVALID_CODE_SELECTOR"
    },
    {
      name: "code trigger with propFields",
      mutateConfig: (cfg) => {
        cfg.trackables[4].propFields = ["href"];
      },
      expectedCode: "FORBIDDEN_PROP_FIELDS_ON_CODE"
    }
  ];

  for (const m of mutations) {
    const cfg = baselineConfig();
    const html = baselineHtml();
    if (m.mutateConfig) m.mutateConfig(cfg);
    if (m.mutateHtml) m.mutateHtml(html);

    runWithTempSite(html, (siteRoot) => {
      const report = lintTrackables({ config: cfg, siteRoot });
      assert.equal(report.ok, false, `Mutation was NOT caught: ${m.name}`);
      assert.ok(
        report.errors.some((e) => e.code === m.expectedCode),
        `Mutation "${m.name}" expected ${m.expectedCode}, got: ${JSON.stringify(report.errors)}`
      );
    });

    // For config mutations, also prove collector.attach() fails closed with bound === 0
    if (m.mutateConfig && m.expectedCode !== "MISSING_SURFACE") {
      const env = createMockEnv("/");
      const collector = createCollector(cfg, { document: env.doc, window: env.win, storage: env.storage });
      const attachRes = collector.attach();
      assert.equal(attachRes.ok, false, `attach() failed to reject mutation: ${m.name}`);
      assert.equal(attachRes.bound, 0, `attach() leaked listeners on mutation: ${m.name}`);
      assert.equal(env.doc.listeners.length, 0);
      assert.equal(env.win.listeners.length, 0);
    }
  }
});

test("runtime invariant mutations: oracle catches payload leak, dropped pagehide flush, unresolved '*' surface, and broken cbs truncation", () => {
  // Mutation 1: Payload leak on count policy
  assert.throws(() => {
    assertRuntimeInvariants({
      resolveSurfaceFn: resolveSurface,
      collectorFactory: (cfg, opts) => {
        const originalTransport = opts.transport;
        return createCollector(cfg, {
          ...opts,
          transport: (batch, ctx) => {
            const mutatedBatch = batch.map((ev) =>
              ev.policy === "count" ? { ...ev, payload: { leaked: true } } : ev
            );
            return originalTransport(mutatedBatch, ctx);
          }
        });
      }
    });
  }, /Invalid emitted event|payload/);

  // Mutation 2: Dropped pagehide flush
  assert.throws(() => {
    assertRuntimeInvariants({
      resolveSurfaceFn: resolveSurface,
      collectorFactory: (cfg, opts) => {
        const sabotagedWin = {
          location: opts.window.location,
          addEventListener: (type, fn, o) => {
            if (type === "pagehide") return; // MUTATION: drop pagehide listener!
            opts.window.addEventListener(type, fn, o);
          },
          removeEventListener: (type, fn, o) => opts.window.removeEventListener(type, fn, o),
          dispatchEvent: (e) => opts.window.dispatchEvent(e)
        };
        return createCollector(cfg, { ...opts, window: sabotagedWin });
      }
    });
  }, /pagehide must flush/);

  // Mutation 3: Unresolved "*" surface
  assert.throws(() => {
    assertRuntimeInvariants({
      resolveSurfaceFn: (declared) => declared, // MUTATION: never resolves "*"!
      collectorFactory: createCollector
    });
  }, /index\.html/);

  // Mutation 4: Broken cbs truncation (never increments truncatedCount)
  assert.throws(() => {
    assertRuntimeInvariants({
      resolveSurfaceFn: resolveSurface,
      collectorFactory: (cfg, opts) => {
        const inner = createCollector(cfg, opts);
        return {
          ...inner,
          getStats: () => {
            const s = inner.getStats();
            s["ctx-nav-click"].truncatedCount = 0; // MUTATION: suppress truncatedCount
            return s;
          }
        };
      }
    });
  }, /truncatedCount must increment/);
});

test("validateConfig rejects extra/mutated event shapes and no-endpoint flush never drops events", () => {
  // Mutation 5: no-endpoint flush must NOT clear buffer
  const env = createMockEnv("/");
  const collector = createCollector(baselineConfig(), {
    document: env.doc,
    window: env.win,
    storage: env.storage
  });
  collector.attach();
  const before = collector.getBuffer().length;
  assert.equal(before, 1);

  const flushRes = collector.flush();
  assert.equal(flushRes.sent, false);
  assert.equal(flushRes.reason, "no-endpoint");
  assert.equal(collector.getBuffer().length, before);
  collector.detach();

  // Confirm validateConfig catches schemaVersion drift
  const badVersion = baselineConfig();
  badVersion.schemaVersion = 1;
  assert.equal(validateConfig(badVersion).valid, false);
});
