import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  extractSelectorTokens,
  lintTrackables,
  parseHtmlSurface
} from "../src/linter.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const cliPath = path.resolve(__dirname, "..", "bin", "trackables.js");

function withTempSite(files, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trackables-lint-"));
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

test("extractSelectorTokens ignores attribute brackets and extracts unique #id and .class tokens", () => {
  const tokens = extractSelectorTokens('nav .nav-links a[href="#section-1"][data-cls=".fake"], #cta-btn.primary');
  assert.deepEqual(tokens.ids, ["cta-btn"]);
  assert.deepEqual(tokens.classes, ["nav-links", "primary"]);
  assert.ok(tokens.tags.includes("nav"));
  assert.ok(tokens.tags.includes("a"));
});

test("parseHtmlSurface ignores comments, scripts, and styles while indexing real DOM tokens", () => {
  const html = `
    <!doctype html>
    <html>
      <head>
        <style>.only-in-css { color: red; }</style>
      </head>
      <body>
        <!-- <div id="commented-id" class="commented-cls"></div> -->
        <nav class="top-nav"><a id="home-link" class="nav-link active" href="index.html">Home</a></nav>
        <input id="query-box" class="search-input" type="search" />
        <script>const html = '<div id="script-id" class="script-cls"></div>';</script>
      </body>
    </html>
  `;
  const parsed = parseHtmlSurface(html);
  assert.equal(parsed.ids.has("home-link"), true);
  assert.equal(parsed.ids.has("query-box"), true);
  assert.equal(parsed.ids.has("commented-id"), false);
  assert.equal(parsed.ids.has("script-id"), false);

  assert.equal(parsed.classes.has("top-nav"), true);
  assert.equal(parsed.classes.has("nav-link"), true);
  assert.equal(parsed.classes.has("only-in-css"), false);
  assert.equal(parsed.classes.has("commented-cls"), false);
  assert.equal(parsed.classes.has("script-cls"), false);
  assert.equal(parsed.freeTextInputs.length, 1);
  assert.equal(parsed.freeTextInputs[0].id, "query-box");
});

test("lintTrackables validates surfaces, selectors, and HTML input sanitization", () => {
  withTempSite(
    {
      "index.html": `
        <html><body>
          <nav><div class="nav-links"><a href="about.html">About</a></div></nav>
          <div id="localResults"></div>
          <input id="site-search" class="search-field" type="text" />
        </body></html>
      `,
      "about.html": `<html><body><button id="contact-btn" class="cta">Contact</button></body></html>`
    },
    (siteRoot) => {
      const validConfig = {
        schemaVersion: 2,
        configVersion: "2.0",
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
            cbs: 32
          },
          {
            ctxId: "ctx-dynamic-result",
            surface: "index.html",
            trigger: "event",
            selector: "#localResults a",
            jsEvent: "click",
            policy: "data",
            propFields: ["href"],
            cbs: 32
          },
          {
            ctxId: "ctx-search-len",
            surface: "index.html",
            trigger: "event",
            selector: "#site-search",
            jsEvent: "change",
            policy: "data",
            propFields: ["value"],
            sanitizers: { value: "lengthBucket" },
            cbs: 32
          }
        ]
      };

      const passReport = lintTrackables({ config: validConfig, siteRoot });
      assert.equal(passReport.ok, true, JSON.stringify(passReport.errors));
      assert.equal(passReport.summary.surfacesDiscovered, 2);

      // Missing literal surface
      const badSurface = structuredClone(validConfig);
      badSurface.trackables[1].surface = "missing.html";
      const missingRes = lintTrackables({ config: badSurface, siteRoot });
      assert.equal(missingRes.ok, false);
      assert.ok(missingRes.errors.some((e) => e.code === "MISSING_SURFACE"));

      // Dead class selector
      const deadClass = structuredClone(validConfig);
      deadClass.trackables[1].selector = "nav .does-not-exist a";
      const deadClassRes = lintTrackables({ config: deadClass, siteRoot });
      assert.equal(deadClassRes.ok, false);
      assert.ok(deadClassRes.errors.some((e) => e.code === "DEAD_SELECTOR_CLASS"));

      // Dead ID selector
      const deadId = structuredClone(validConfig);
      deadId.trackables[2].selector = "#ghostResults a";
      const deadIdRes = lintTrackables({ config: deadId, siteRoot });
      assert.equal(deadIdRes.ok, false);
      assert.ok(deadIdRes.errors.some((e) => e.code === "DEAD_SELECTOR_ID"));

      // HTML <input> matched by #id reading .value without sanitizer
      const unsanitizedByHtml = structuredClone(validConfig);
      delete unsanitizedByHtml.trackables[3].sanitizers;
      const unsanitizedRes = lintTrackables({ config: unsanitizedByHtml, siteRoot });
      assert.equal(unsanitizedRes.ok, false);
      assert.ok(unsanitizedRes.errors.some((e) => e.code === "UNSANITIZED_INPUT_VALUE"));
    }
  );
});

test("CLI `trackables check` exits 0 on valid site, 1 on failures, and emits valid JSON with --json", () => {
  withTempSite(
    {
      "index.html": `<html><body><button id="buy-now" class="cta">Buy</button></body></html>`,
      "trackables.config.json": JSON.stringify({
        schemaVersion: 2,
        configVersion: "2.0",
        trackables: [
          {
            ctxId: "ctx-buy",
            surface: "index.html",
            trigger: "event",
            selector: "#buy-now.cta",
            jsEvent: "click",
            policy: "count",
            cbs: null
          }
        ]
      }),
      "bad.config.json": JSON.stringify({
        schemaVersion: 2,
        configVersion: "2.0",
        trackables: [
          {
            ctxId: "ctx-dead",
            surface: "index.html",
            trigger: "event",
            selector: "#nonexistent",
            jsEvent: "click",
            policy: "count",
            cbs: null
          }
        ]
      })
    },
    (siteRoot) => {
      const okRun = spawnSync(
        process.execPath,
        [cliPath, "check", "--config", path.join(siteRoot, "trackables.config.json"), "--site-root", siteRoot, "--json"],
        { encoding: "utf8" }
      );
      assert.equal(okRun.status, 0, okRun.stderr);
      const okJson = JSON.parse(okRun.stdout);
      assert.equal(okJson.ok, true);

      const failRun = spawnSync(
        process.execPath,
        [cliPath, "check", "--config", path.join(siteRoot, "bad.config.json"), "--site-root", siteRoot, "--json"],
        { encoding: "utf8" }
      );
      assert.equal(failRun.status, 1);
      const failJson = JSON.parse(failRun.stdout);
      assert.equal(failJson.ok, false);
      assert.ok(failJson.errors.some((e) => e.code === "DEAD_SELECTOR_ID"));
    }
  );
});

test("CLI `--require-code-sanitizers` enforces sanitizers on trigger: 'code' dataFields", () => {
  withTempSite(
    {
      "index.html": `<html><body><h1>Home</h1></body></html>`,
      "code.config.json": JSON.stringify({
        schemaVersion: 2,
        configVersion: "2.0",
        trackables: [
          {
            ctxId: "ctx-session-path",
            surface: "*",
            trigger: "code",
            selector: null,
            jsEvent: null,
            policy: "data",
            dataFields: ["path"],
            cbs: 10
          }
        ]
      })
    },
    (siteRoot) => {
      const cfgPath = path.join(siteRoot, "code.config.json");
      const defaultRun = spawnSync(
        process.execPath,
        [cliPath, "check", "--config", cfgPath, "--site-root", siteRoot, "--json"],
        { encoding: "utf8" }
      );
      assert.equal(defaultRun.status, 0, defaultRun.stderr);

      const strictRun = spawnSync(
        process.execPath,
        [cliPath, "check", "--config", cfgPath, "--site-root", siteRoot, "--require-code-sanitizers", "--json"],
        { encoding: "utf8" }
      );
      assert.equal(strictRun.status, 1);
      const strictJson = JSON.parse(strictRun.stdout);
      assert.ok(strictJson.errors.some((e) => e.code === "UNSANITIZED_CODE_DATA_FIELD"));
    }
  );
});
