import {
  createBeaconTransport,
  createCollector,
  createMemoryTransport,
  resolveSurface,
  validateEvent
} from "./vendor/trackables/index.js";
import {
  MIRROR_STORAGE_KEY,
  appendMirroredEvent,
  clearMirroredEvents,
  readMirroredEvents
} from "./storage-mirror.js";

const baseConfig = await fetch("./trackables.config.json").then((r) => r.json());

// UI references
const pillInteracted = document.getElementById("pill-interacted");
const pillSurface = document.getElementById("pill-surface");
const pillVisit = document.getElementById("pill-visit");
const pillBuffer = document.getElementById("pill-buffer");
const identitySelect = document.getElementById("identity-mode-select");
const btnFlushNow = document.getElementById("btn-flush-now");
const btnTestNoEndpoint = document.getElementById("btn-test-no-endpoint");
const btnToggleCues = document.getElementById("btn-toggle-cues");
const btnClearStorage = document.getElementById("btn-clear-storage");
const noEndpointNotice = document.getElementById("no-endpoint-notice");

const panelEvents = document.getElementById("panel-events");
const panelStorage = document.getElementById("panel-storage");
const panelStats = document.getElementById("panel-stats");
const panelWire = document.getElementById("panel-wire");
const panelConfig = document.getElementById("panel-config");
const wirePreview = document.getElementById("wire-preview");
const configJsonView = document.getElementById("config-json-view");
const storageJsonView = document.getElementById("storage-json-view");
const storageMeta = document.getElementById("storage-meta");
const pillStorageSync = document.getElementById("pill-storage-sync");
const btnRefreshStorage = document.getElementById("btn-refresh-storage");
const tabEventsCount = document.getElementById("tab-events-count");

const cbsTapBtn = document.getElementById("cbs-tap-btn");
const cbsBurstBtn = document.getElementById("cbs-burst-btn");
const cbsTotalEl = document.getElementById("cbs-total");
const cbsRetainedEl = document.getElementById("cbs-retained");
const cbsTruncatedEl = document.getElementById("cbs-truncated");
const ringSlotsEl = document.getElementById("ring-slots");

const faultOutput = document.getElementById("fault-output");
const dropNotice = document.getElementById("drop-notice");
const codeLogNotice = document.getElementById("codelog-notice");

let activeTab = "events";
let collector = null;
let transport = createMemoryTransport();
let observedLog = readMirroredEvents();
let currentPathname = window.location.pathname || "/";
const sessionNavTrail = [resolveSurface("*", { pathname: currentPathname })];
let tapSequence = 1;
let dynamicCounter = 2;

function clone(obj) {
  return typeof structuredClone === "function" ? structuredClone(obj) : JSON.parse(JSON.stringify(obj));
}

function escapeHtml(str) {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function renderStatus() {
  if (!collector) return;
  const interacted = collector.hasInteracted();
  pillInteracted.textContent = `interacted: ${interacted}`;
  pillInteracted.className = `pill ${interacted ? "ok" : "warn"}`;

  const resolved = resolveSurface("*", { pathname: currentPathname });
  pillSurface.textContent = `surface: ${resolved}`;

  const vid = collector.getVisitId();
  pillVisit.textContent = `visitId: ${vid === null ? "null" : vid.length > 14 ? `${vid.slice(0, 14)}…` : vid}`;
  pillBuffer.textContent = `buffered: ${collector.getBuffer().length} · flushed: ${transport.events.length}`;
  tabEventsCount.textContent = String(observedLog.length);
}

function renderRingVisualizer() {
  if (!collector) return;
  const stat = collector.getStats()["ctx-cbs-tap"];
  if (!stat) return;

  cbsTotalEl.textContent = `count: ${stat.count}`;
  cbsRetainedEl.textContent = `retained: ${stat.retainedCount} / ${stat.cbs}`;
  cbsTruncatedEl.textContent = `truncatedCount: ${stat.truncatedCount}`;
  cbsTruncatedEl.className = `pill ${stat.truncatedCount > 0 ? "warn" : "ok"}`;

  const slots = [];
  for (let i = 0; i < stat.cbs; i++) {
    const entry = stat.entries?.[i];
    if (entry) {
      slots.push(`<div class="ring-slot filled">#${escapeHtml(entry.payload?.tapSeq ?? "?")}</div>`);
    } else {
      slots.push(`<div class="ring-slot">slot ${i + 1}</div>`);
    }
  }
  ringSlotsEl.innerHTML = slots.join("");
}

function renderEventsPanel() {
  if (observedLog.length === 0) {
    panelEvents.innerHTML = `<div class="notice">No events captured yet. Interact with any control on the left.</div>`;
    return;
  }

  panelEvents.innerHTML = observedLog
    .slice(0, 40)
    .map(({ event, valid }) => {
      const hasPayload = Object.hasOwn(event, "payload");
      const policyBadge = hasPayload
        ? `<span class="pill accent">policy: data</span>`
        : `<span class="pill ok">policy: ${escapeHtml(event.policy)} · NO PAYLOAD</span>`;
      const truncBadge =
        event.truncatedCount > 0
          ? `<span class="pill warn">truncated: ${event.truncatedCount}</span>`
          : "";
      const schemaBadge = valid
        ? `<span class="pill ok">v2 valid</span>`
        : `<span class="pill err">invalid</span>`;

      return `
        <div class="event-card">
          <div class="event-card-head">
            <span class="event-ctx">${escapeHtml(event.ctxId)}</span>
            <div class="row" style="gap: 0.3rem">
              ${policyBadge}
              ${truncBadge}
              ${schemaBadge}
            </div>
          </div>
          <pre>${escapeHtml(JSON.stringify(event, null, 2))}</pre>
        </div>
      `;
    })
    .join("");
}

function renderStatsPanel() {
  if (!collector) return;
  const stats = Object.values(collector.getStats());
  const rows = stats
    .map(
      (s) => `
      <tr>
        <td>${escapeHtml(s.ctxId)}</td>
        <td>${escapeHtml(s.policy)}</td>
        <td>${s.count}</td>
        <td>${s.cbs === null ? "null" : `${s.retainedCount}/${s.cbs}`}</td>
        <td>${s.truncatedCount}</td>
      </tr>
    `
    )
    .join("");

  panelStats.innerHTML = `
    <table class="stats-table">
      <thead>
        <tr>
          <th>ctxId</th>
          <th>policy</th>
          <th>count</th>
          <th>retained/cbs</th>
          <th>truncated</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
  `;
}

function renderStoragePanel() {
  let raw = null;
  try {
    raw = window.localStorage.getItem(MIRROR_STORAGE_KEY);
  } catch {
    raw = null;
  }
  const bytes = raw ? new TextEncoder().encode(raw).length : 0;
  const nowStr = new Date().toISOString().slice(11, 23) + "Z";
  const count = observedLog.length;

  if (pillStorageSync) {
    const kb = (bytes / 1024).toFixed(1);
    pillStorageSync.textContent = `localStorage · ${count} (${kb} KB) · synced ${nowStr.slice(0, 8)}`;
    pillStorageSync.className = `pill ${count > 0 ? "ok" : ""}`;
  }
  if (storageMeta) {
    storageMeta.textContent = `${MIRROR_STORAGE_KEY} · ${count} entries · ${bytes} B · ${nowStr}`;
  }
  if (storageJsonView) {
    if (!raw) {
      storageJsonView.textContent = "(empty — key not set in window.localStorage)";
    } else {
      try {
        storageJsonView.textContent = JSON.stringify(JSON.parse(raw), null, 2);
      } catch {
        storageJsonView.textContent = raw;
      }
    }
  }
}

function renderAll() {
  renderStatus();
  renderRingVisualizer();
  renderEventsPanel();
  renderStoragePanel();
  renderStatsPanel();
}

function mountCollector(identityMode) {
  if (collector) {
    collector.detach();
  }
  const activeConfig = clone(baseConfig);
  activeConfig.identity = {
    mode: identityMode,
    storageKey: "trackables.visitId"
  };

  configJsonView.textContent = JSON.stringify(activeConfig, null, 2);
  transport = createMemoryTransport();

  collector = createCollector(activeConfig, {
    transport,
    location: { pathname: currentPathname },
    getIdentity: () => "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
    getMeta: (surface) => ({ showcase: "live", surface }),
    onSanitizerDrop: (info) => {
      codeLogNotice.classList.remove("hidden", "ok");
      codeLogNotice.classList.add("warn");
      codeLogNotice.textContent =
        `onSanitizerDrop fired: ${JSON.stringify(info)} — raw PII was physically dropped before emit!`;
    },
    onEvent: (event) => {
      const check = validateEvent(event);
      observedLog = appendMirroredEvent(event, check.valid);
      renderAll();
    }
  });

  const res = collector.attach();
  if (!res.ok) {
    faultOutput.textContent = JSON.stringify(res, null, 2);
  }
  renderAll();
}

// Keep `interacted` pill synced as soon as first pointer/key/scroll happens
for (const evType of ["pointerdown", "keydown", "scroll"]) {
  window.addEventListener(
    evType,
    () => {
      requestAnimationFrame(renderStatus);
    },
    { capture: true, passive: true, once: true }
  );
}

// Identity mode switcher
identitySelect.addEventListener("change", () => {
  mountCollector(identitySelect.value);
});

// Flush controls
btnFlushNow.addEventListener("click", () => {
  const res = collector.flush({ reason: "manual-button" });
  noEndpointNotice.classList.remove("hidden", "warn", "err");
  noEndpointNotice.classList.add("ok");
  noEndpointNotice.textContent = `flush() → ${JSON.stringify(res)}`;
  renderStatus();
});

btnTestNoEndpoint.addEventListener("click", () => {
  const probe = createCollector(clone(baseConfig), {
    location: { pathname: currentPathname }
  });
  probe.attach();
  const before = probe.getBuffer().length;
  const res = probe.flush();
  const after = probe.getBuffer().length;
  probe.detach();

  noEndpointNotice.classList.remove("hidden", "ok", "err");
  noEndpointNotice.classList.add("warn");
  noEndpointNotice.textContent =
    `no-endpoint flush() → ${JSON.stringify(res)} (buffer before=${before}, after=${after} — preserved!)`;
});

btnClearStorage.addEventListener("click", () => {
  observedLog = clearMirroredEvents();
  noEndpointNotice.classList.remove("hidden", "warn", "err");
  noEndpointNotice.classList.add("ok");
  noEndpointNotice.textContent = `Cleared "${MIRROR_STORAGE_KEY}" from localStorage.`;
  renderAll();
});

if (btnToggleCues) {
  btnToggleCues.addEventListener("click", () => {
    const next = !document.body.classList.contains("show-interactive");
    document.body.classList.toggle("show-interactive", next);
    btnToggleCues.setAttribute("aria-pressed", String(next));
    btnToggleCues.innerHTML = `<span class="cue-dot" aria-hidden="true"></span>Interactive cues: ${next ? "ON" : "OFF"}`;
  });
}

// Keep inspector synced if another tab (e.g., concepts.html) writes or clears localStorage
window.addEventListener("storage", (e) => {
  if (e.key === null || e.key === MIRROR_STORAGE_KEY) {
    observedLog = readMirroredEvents();
    renderAll();
  }
});

if (btnRefreshStorage) {
  btnRefreshStorage.addEventListener("click", () => {
    observedLog = readMirroredEvents();
    renderAll();
  });
}

// Inspector tabs
for (const btn of document.querySelectorAll(".tab-btn")) {
  btn.addEventListener("click", () => {
    activeTab = btn.dataset.tab;
    for (const b of document.querySelectorAll(".tab-btn")) {
      b.classList.toggle("active", b === btn);
    }
    panelEvents.classList.toggle("hidden", activeTab !== "events");
    panelStorage.classList.toggle("hidden", activeTab !== "storage");
    panelStats.classList.toggle("hidden", activeTab !== "stats");
    panelWire.classList.toggle("hidden", activeTab !== "wire");
    panelConfig.classList.toggle("hidden", activeTab !== "config");
    renderAll();
  });
}

// Beacon / Fetch wire preview (runs real createBeaconTransport + createFetchTransport with intercepted I/O)
async function runWirePreview({ forceFetchFallback }) {
  const sampleBatch = collector.getBuffer().length > 0
    ? collector.getBuffer()
    : observedLog.slice(0, 3).map((entry) => entry.event);

  if (sampleBatch.length === 0) {
    wirePreview.textContent = "Interact with any control first to capture at least one event.";
    return;
  }

  let captured = null;
  const beaconTransport = createBeaconTransport("https://telemetry.example.com/api/collect", {
    navigatorImpl: {
      sendBeacon: (url, blob) => {
        if (forceFetchFallback) return false;
        captured = {
          method: "navigator.sendBeacon",
          url,
          contentType: blob.type,
          byteLength: blob.size,
          blob
        };
        return true;
      }
    },
    fetchImpl: async (url, init) => {
      captured = {
        method: "fetch (keepalive fallback)",
        url,
        init: {
          method: init.method,
          headers: init.headers,
          keepalive: init.keepalive,
          credentials: init.credentials,
          referrerPolicy: init.referrerPolicy
        },
        body: JSON.parse(init.body)
      };
      return { ok: true, status: 202 };
    }
  });

  const outcome = await beaconTransport(sampleBatch, {
    reason: forceFetchFallback ? "manual-fetch-fallback" : "pagehide",
    schemaVersion: baseConfig.schemaVersion,
    configVersion: baseConfig.configVersion
  });

  if (captured?.blob && typeof captured.blob.text === "function") {
    const parsedBody = JSON.parse(await captured.blob.text());
    captured = {
      method: captured.method,
      url: captured.url,
      contentType: captured.contentType,
      byteLength: captured.byteLength,
      body: parsedBody
    };
  }

  wirePreview.textContent = JSON.stringify({ outcome, request: captured }, null, 2);
}

document.getElementById("btn-sim-beacon").addEventListener("click", () => {
  runWirePreview({ forceFetchFallback: false });
});

document.getElementById("btn-sim-fetch-fallback").addEventListener("click", () => {
  runWirePreview({ forceFetchFallback: true });
});

// Station 1: SPA route transitions
for (const btn of document.querySelectorAll(".spa-route-btn")) {
  btn.addEventListener("click", () => {
    currentPathname = btn.dataset.route;
    sessionNavTrail.push(resolveSurface("*", { pathname: currentPathname }));
    if (sessionNavTrail.length > 8) sessionNavTrail.shift();
    collector.notifyRouteChange({ pathname: currentPathname });
    dropProbeCollector.notifyRouteChange({ pathname: currentPathname });
    renderAll();
  });
}

// Station 1: Dynamic DOM injection
document.getElementById("btn-add-dynamic").addEventListener("click", () => {
  dynamicCounter += 1;
  const a = document.createElement("a");
  a.href = `#item-${dynamicCounter}`;
  a.className = "dyn-item";
  a.dataset.itemIndex = String(dynamicCounter);
  a.textContent = `Dynamic Result #${dynamicCounter}`;
  document.getElementById("dynamic-list").appendChild(a);
});

// Prevent navigation jump when clicking dynamic demo hash links
document.getElementById("dynamic-list").addEventListener("click", (e) => {
  if (e.target.closest("a.dyn-item")) {
    e.preventDefault();
  }
});

// Station 1: Capture-phase form submit
document.getElementById("capture-form").addEventListener("submit", (e) => {
  e.preventDefault();
});

// Station 1: Dynamic visible card injection
let visCardCount = 0;
document.getElementById("btn-inject-visible").addEventListener("click", () => {
  visCardCount += 1;
  const card = document.createElement("div");
  card.className = "visible-box dyn-visible-card";
  card.style.marginTop = "0.5rem";
  card.innerHTML = `<strong>Dynamic Visibility Card #${visCardCount}</strong> — registered via <code>MutationObserver</code> + <code>IntersectionObserver</code>.`;
  document.getElementById("dynamic-visible-host").appendChild(card);
});

// Station 2: Isolated runtime defense-in-depth sandbox for unsanitized .value drop
const dropProbeCollector = createCollector(
  {
    schemaVersion: 2,
    configVersion: "2.0-sandbox",
    flushIntervalMs: 0,
    identity: { mode: "none" },
    trackables: [
      {
        ctxId: "ctx-unsanitized-probe",
        surface: "*",
        trigger: "event",
        selector: ".unsanitized-probe",
        jsEvent: "change",
        policy: "data",
        propFields: ["value", "name"],
        cbs: 5
      }
    ]
  },
  {
    transport: createMemoryTransport(),
    location: { pathname: currentPathname },
    onSanitizerDrop: (info) => {
      dropNotice.classList.remove("hidden", "ok");
      dropNotice.classList.add("warn");
      dropNotice.textContent = `onSanitizerDrop fired: ${JSON.stringify(info)} — raw .value was physically dropped!`;
    },
    onEvent: (event) => {
      const check = validateEvent(event);
      observedLog = appendMirroredEvent(event, check.valid);
      renderAll();
    }
  }
);
dropProbeCollector.attach();

// Station 3: CBS ring-buffer stepper
cbsTapBtn.addEventListener("click", () => {
  tapSequence += 1;
  cbsTapBtn.dataset.tapSeq = String(tapSequence);
  cbsTapBtn.textContent = `Tap Control (#${tapSequence})`;
  renderRingVisualizer();
});

cbsBurstBtn.addEventListener("click", () => {
  for (let i = 0; i < 7; i++) {
    cbsTapBtn.click();
  }
});

// Station 4: Programmatic codeLog() demos
document.getElementById("btn-codelog-timeout").addEventListener("click", () => {
  try {
    const err = new Error("Upstream checkout timeout");
    err.code = "TIMEOUT";
    throw err;
  } catch (err) {
    const res = collector.codeLog("ctx-app-error", {
      module: "app.js",
      fn: "submitCheckout",
      errorCode: err.code,
      step: 2,
      retryCount: 1,
      secretToken: "sk_live_dropped_automatically"
    });
    codeLogNotice.classList.remove("hidden", "warn");
    codeLogNotice.classList.add("ok");
    codeLogNotice.textContent = `codeLog("ctx-app-error") → payload=${JSON.stringify(res.event?.payload)} (secretToken stripped)`;
  }
});

document.getElementById("btn-codelog-unknown").addEventListener("click", () => {
  const res = collector.codeLog("ctx-app-error", {
    module: "app.js",
    fn: "submitCheckout",
    errorCode: "UNEXPECTED_DB_LOCK_alice@example.com",
    step: 3,
    retryCount: 2
  });
  codeLogNotice.classList.remove("hidden", "warn");
  codeLogNotice.classList.add("ok");
  codeLogNotice.textContent = `allowlist sanitized errorCode → payload=${JSON.stringify(res.event?.payload)}`;
});

document.getElementById("btn-codelog-path").addEventListener("click", () => {
  const pathStr = sessionNavTrail.join(" > ");
  const res = collector.codeLog("ctx-session-path", {
    module: "app.js",
    fn: "logSessionPath",
    path: pathStr,
    depth: sessionNavTrail.length
  });
  codeLogNotice.classList.remove("hidden", "warn");
  codeLogNotice.classList.add("ok");
  codeLogNotice.textContent = `codeLog("ctx-session-path") → payload=${JSON.stringify(res.event?.payload)}`;
});

document.getElementById("btn-codelog-pii").addEventListener("click", () => {
  collector.codeLog("ctx-session-path", {
    module: "app.js",
    fn: "logSessionPath",
    path: "index.html > /users/alice@example.com/settings",
    depth: sessionNavTrail.length + 1
  });
});

// Station 5: Live fail-closed mutation lab
for (const btn of document.querySelectorAll(".fault-btn")) {
  btn.addEventListener("click", () => {
    const mutated = clone(baseConfig);
    const fault = btn.dataset.fault;

    if (fault === "missing-jsevent") {
      mutated.trackables[1].jsEvent = null;
    } else if (fault === "payload-leak") {
      mutated.trackables[0].propFields = ["href"];
    } else if (fault === "unsanitized-input") {
      const target = mutated.trackables.find((t) => t.ctxId === "ctx-san-length");
      delete target.sanitizers;
    } else if (fault === "invalid-cbs") {
      mutated.trackables[1].cbs = 0;
    } else if (fault === "extra-prop") {
      mutated.trackables[0].unexpectedKey = "rejected-by-schema";
    }

    const testCollector = createCollector(mutated, {
      document: { addEventListener() {}, removeEventListener() {} },
      window: { addEventListener() {}, removeEventListener() {}, location: { pathname: "/" } }
    });
    const res = testCollector.attach();
    faultOutput.textContent = JSON.stringify(res, null, 2);
  });
}

// Initial mount
mountCollector("visit");
