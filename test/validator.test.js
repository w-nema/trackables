import test from "node:test";
import assert from "node:assert/strict";
import {
  detectPiiPattern,
  sanitizeValue,
  sha256Hex,
  validateConfig,
  validateEvent,
  validateSanitizerSpec
} from "../src/index.js";

function makeBaseConfig(overrides = {}) {
  return {
    schemaVersion: 2,
    configVersion: "2.0",
    flushBatchSize: 20,
    flushIntervalMs: 5000,
    identity: {
      mode: "visit",
      storageKey: "trackables.visitId"
    },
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
        ctxId: "ctx-nav-link-click",
        surface: "index.html",
        trigger: "event",
        selector: "nav .nav-links a",
        jsEvent: "click",
        policy: "data",
        propFields: ["href"],
        cbs: 32
      }
    ],
    ...overrides
  };
}

test("validateConfig accepts a valid v2 config matching the spec", () => {
  const res = validateConfig(makeBaseConfig());
  assert.equal(res.valid, true);
  assert.deepEqual(res.errors, []);
});

test("validateConfig rejects unknown top-level, identity, and trackable properties", () => {
  const cfg = makeBaseConfig({ extraRoot: true });
  cfg.identity.extraIdentity = "nope";
  cfg.trackables[0].extraTrackable = 123;

  const res = validateConfig(cfg);
  assert.equal(res.valid, false);
  const codes = res.errors.map((e) => e.code);
  assert.equal(codes.filter((c) => c === "ADDITIONAL_PROPERTY").length, 3);
});

test("validateConfig enforces trigger / selector / jsEvent matrix", () => {
  // load with non-document selector & non-null jsEvent
  let res = validateConfig(
    makeBaseConfig({
      trackables: [
        {
          ctxId: "ctx-bad-load",
          surface: "*",
          trigger: "load",
          selector: "body",
          jsEvent: "load",
          policy: "count",
          cbs: null
        }
      ]
    })
  );
  assert.equal(res.valid, false);
  assert.ok(res.errors.some((e) => e.code === "INVALID_LOAD_SELECTOR"));
  assert.ok(res.errors.some((e) => e.code === "FORBIDDEN_JS_EVENT"));

  // event missing jsEvent
  res = validateConfig(
    makeBaseConfig({
      trackables: [
        {
          ctxId: "ctx-missing-jsevent",
          surface: "*",
          trigger: "event",
          selector: "button.cta",
          jsEvent: null,
          policy: "count",
          cbs: null
        }
      ]
    })
  );
  assert.equal(res.valid, false);
  assert.ok(res.errors.some((e) => e.code === "MISSING_JS_EVENT"));

  // visible with non-null jsEvent
  res = validateConfig(
    makeBaseConfig({
      trackables: [
        {
          ctxId: "ctx-bad-visible",
          surface: "*",
          trigger: "visible",
          selector: ".hero",
          jsEvent: "scroll",
          policy: "timestamp",
          cbs: 10
        }
      ]
    })
  );
  assert.equal(res.valid, false);
  assert.ok(res.errors.some((e) => e.code === "FORBIDDEN_JS_EVENT"));
});

test("validateConfig enforces policy / cbs / propFields / dataFields / sanitizers matrix", () => {
  // count with non-null cbs and propFields
  let res = validateConfig(
    makeBaseConfig({
      trackables: [
        {
          ctxId: "ctx-bad-count",
          surface: "*",
          trigger: "event",
          selector: "a.link",
          jsEvent: "click",
          policy: "count",
          cbs: 32,
          propFields: ["href"]
        }
      ]
    })
  );
  assert.equal(res.valid, false);
  assert.ok(res.errors.some((e) => e.code === "INVALID_COUNT_CBS"));
  assert.ok(res.errors.some((e) => e.code === "FORBIDDEN_PROP_FIELDS"));

  // timestamp with dataFields and cbs: 0
  res = validateConfig(
    makeBaseConfig({
      trackables: [
        {
          ctxId: "ctx-bad-ts",
          surface: "*",
          trigger: "event",
          selector: "a.link",
          jsEvent: "click",
          policy: "timestamp",
          cbs: 0,
          dataFields: ["id"]
        }
      ]
    })
  );
  assert.equal(res.valid, false);
  assert.ok(res.errors.some((e) => e.code === "INVALID_CBS"));
  assert.ok(res.errors.some((e) => e.code === "FORBIDDEN_DATA_FIELDS"));

  // data with cbs: -1 allowed in Layer 1 default mode, rejected when forbidUnboundedCbs: true
  const unboundedCfg = makeBaseConfig({
    trackables: [
      {
        ctxId: "ctx-dev-unbounded",
        surface: "*",
        trigger: "event",
        selector: "a.link",
        jsEvent: "click",
        policy: "data",
        propFields: ["href"],
        cbs: -1
      }
    ]
  });
  assert.equal(validateConfig(unboundedCfg).valid, true);
  assert.equal(validateConfig(unboundedCfg, { forbidUnboundedCbs: true }).valid, false);

  // data reading input .value without sanitizer fails validation
  const unsanitizedInput = makeBaseConfig({
    trackables: [
      {
        ctxId: "ctx-search-input",
        surface: "*",
        trigger: "event",
        selector: "input.search-box",
        jsEvent: "change",
        policy: "data",
        propFields: ["value"],
        cbs: 32
      }
    ]
  });
  res = validateConfig(unsanitizedInput);
  assert.equal(res.valid, false);
  assert.ok(res.errors.some((e) => e.code === "UNSANITIZED_INPUT_VALUE"));

  // Adding a sanitizer makes it valid
  unsanitizedInput.trackables[0].sanitizers = { value: "lengthBucket" };
  assert.equal(validateConfig(unsanitizedInput).valid, true);
});

test("validateConfig rejects duplicate ctxIds and malformed ctxIds", () => {
  const cfg = makeBaseConfig({
    trackables: [
      {
        ctxId: "ctx-dup",
        surface: "*",
        trigger: "load",
        selector: "document",
        jsEvent: null,
        policy: "count",
        cbs: null
      },
      {
        ctxId: "ctx-dup",
        surface: "index.html",
        trigger: "load",
        selector: "document",
        jsEvent: null,
        policy: "count",
        cbs: null
      },
      {
        ctxId: "Bad_Ctx_ID",
        surface: "*",
        trigger: "load",
        selector: "document",
        jsEvent: null,
        policy: "count",
        cbs: null
      }
    ]
  });
  const res = validateConfig(cfg);
  assert.equal(res.valid, false);
  assert.ok(res.errors.some((e) => e.code === "DUPLICATE_CTX_ID"));
  assert.ok(res.errors.some((e) => e.code === "INVALID_CTX_ID"));
});

test("validateEvent enforces payload omission for count/timestamp and bounds for data", () => {
  const baseEvent = {
    id: "550e8400-e29b-41d4-a716-446655440000",
    ts: "2026-12-19T20:30:00.123Z",
    visitId: "550e8400-e29b-41d4-a716-446655440001",
    surface: "index.html",
    ctxId: "ctx-page-view",
    policy: "count",
    interacted: false,
    truncatedCount: 0,
    observedAt: "2026-12-19T20:30:00.100Z",
    meta: {}
  };

  assert.equal(validateEvent(baseEvent).valid, true);

  // Payload leak on count
  const leaked = { ...baseEvent, payload: {} };
  const leakedRes = validateEvent(leaked);
  assert.equal(leakedRes.valid, false);
  assert.ok(leakedRes.errors.some((e) => e.code === "PAYLOAD_FORBIDDEN"));

  // Valid data event
  const dataEvent = { ...baseEvent, policy: "data", payload: { href: "about.html" } };
  assert.equal(validateEvent(dataEvent).valid, true);

  // Oversized payload string (> 512)
  const hugeString = { ...dataEvent, payload: { href: "x".repeat(513) } };
  assert.equal(validateEvent(hugeString).valid, false);
  assert.ok(validateEvent(hugeString).errors.some((e) => e.code === "PAYLOAD_STRING_TOO_LONG"));

  // Too many properties (> 8)
  const tooManyKeys = {
    ...dataEvent,
    payload: { a: 1, b: 2, c: 3, d: 4, e: 5, f: 6, g: 7, h: 8, i: 9 }
  };
  assert.equal(validateEvent(tooManyKeys).valid, false);
  assert.ok(validateEvent(tooManyKeys).errors.some((e) => e.code === "PAYLOAD_TOO_MANY_KEYS"));

  // Non-UUID visitId (e.g. email or numeric user ID) rejected
  const emailVisitId = { ...baseEvent, visitId: "alice@example.com" };
  assert.equal(validateEvent(emailVisitId).valid, false);
  assert.ok(validateEvent(emailVisitId).errors.some((e) => e.code === "INVALID_VISIT_ID"));
  assert.equal(validateEvent({ ...baseEvent, visitId: null }).valid, true);
});

test("sanitizers and synchronous SHA-256 produce exact expected results", () => {
  // Known NIST SHA-256 vectors
  assert.equal(
    sha256Hex(""),
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
  );
  assert.equal(
    sha256Hex("abc"),
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
  );

  // allowlist
  assert.equal(
    sanitizeValue("dark", { type: "allowlist", values: ["light", "dark"] }),
    "dark"
  );
  assert.equal(
    sanitizeValue("custom-pii", { type: "allowlist", values: ["light", "dark"] }),
    "__other__"
  );
  assert.equal(sanitizeValue("anything", "allowlist"), "__other__");

  // lengthBucket
  assert.equal(sanitizeValue("", "lengthBucket"), "0");
  assert.equal(sanitizeValue("hi", "lengthBucket"), "1-5");
  assert.equal(sanitizeValue("hello world", "lengthBucket"), "6-20");
  assert.equal(sanitizeValue("x".repeat(50), "lengthBucket"), "21-100");
  assert.equal(sanitizeValue("x".repeat(120), "lengthBucket"), "101+");

  // nonEmpty
  assert.equal(sanitizeValue("   ", "nonEmpty"), false);
  assert.equal(sanitizeValue("hello", "nonEmpty"), true);

  // hashPrefix
  assert.equal(sanitizeValue("abc", "hashPrefix"), "ba7816bf");
  assert.equal(sanitizeValue("abc", { type: "hashPrefix", length: 12 }), "ba7816bf8f01");

  // spec validator
  assert.equal(validateSanitizerSpec("lengthBucket").valid, true);
  assert.equal(validateSanitizerSpec("bogus").valid, false);
  assert.equal(validateSanitizerSpec({ type: "hashPrefix", length: 2 }).valid, false);

  // PII pattern detector
  assert.deepEqual(detectPiiPattern("home > pricing > checkout"), { matched: false, pattern: null });
  assert.deepEqual(detectPiiPattern("/users/alice@example.com/settings"), { matched: true, pattern: "email" });
  assert.deepEqual(
    detectPiiPattern("Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U"),
    { matched: true, pattern: "jwt" }
  );
  assert.deepEqual(detectPiiPattern("id 123-45-6789"), { matched: true, pattern: "ssn" });
  assert.deepEqual(detectPiiPattern("/reset?token=abc123"), { matched: true, pattern: "secret-query-param" });
});

test("validateConfig enforces trigger: 'code' rules and opt-in requireCodeSanitizers", () => {
  const validCodeCfg = makeBaseConfig({
    trackables: [
      {
        ctxId: "ctx-session-path",
        surface: "*",
        trigger: "code",
        selector: null,
        jsEvent: null,
        policy: "data",
        dataFields: ["path", "depth"],
        cbs: 10
      }
    ]
  });

  // Valid in default mode (protected by runtime PII guard)
  assert.equal(validateConfig(validCodeCfg).valid, true);

  // Omitting dataFields on trigger: "code", policy: "data" uses schema default ["module", "fn"]
  const defaultFieldsCfg = makeBaseConfig({
    trackables: [
      {
        ctxId: "ctx-code-defaults",
        surface: "*",
        trigger: "code",
        selector: null,
        jsEvent: null,
        policy: "data",
        cbs: 10
      }
    ]
  });
  assert.equal(validateConfig(defaultFieldsCfg).valid, true);
  const strictDefaultRes = validateConfig(defaultFieldsCfg, { requireCodeSanitizers: true });
  assert.equal(strictDefaultRes.valid, false);
  assert.equal(strictDefaultRes.errors.filter((e) => e.code === "UNSANITIZED_CODE_DATA_FIELD").length, 2);

  // Rejected in strict requireCodeSanitizers mode
  const strictRes = validateConfig(validCodeCfg, { requireCodeSanitizers: true });
  assert.equal(strictRes.valid, false);
  assert.ok(strictRes.errors.some((e) => e.code === "UNSANITIZED_CODE_DATA_FIELD"));

  // Rejects non-null selector, non-null jsEvent, and propFields on trigger: "code"
  const badCodeCfg = makeBaseConfig({
    trackables: [
      {
        ctxId: "ctx-bad-code",
        surface: "*",
        trigger: "code",
        selector: "#not-allowed",
        jsEvent: "click",
        policy: "data",
        propFields: ["href"],
        dataFields: ["step"],
        cbs: 10
      }
    ]
  });
  const badRes = validateConfig(badCodeCfg);
  assert.equal(badRes.valid, false);
  assert.ok(badRes.errors.some((e) => e.code === "INVALID_CODE_SELECTOR"));
  assert.ok(badRes.errors.some((e) => e.code === "FORBIDDEN_JS_EVENT"));
  assert.ok(badRes.errors.some((e) => e.code === "FORBIDDEN_PROP_FIELDS_ON_CODE"));
});

test("scrubText sanitizer and per-trackable unlinkIdentity validate and fail closed", () => {
  // Valid scrubText shorthand & structured options
  assert.equal(validateSanitizerSpec("scrubText").valid, true);
  assert.equal(
    validateSanitizerSpec({ type: "scrubText", maxTokens: 4, maxTokenLength: 24, dropDigits: true, lowercase: true }).valid,
    true
  );
  assert.equal(validateSanitizerSpec({ type: "scrubText", maxTokens: 0 }).valid, false);
  assert.equal(validateSanitizerSpec({ type: "scrubText", maxTokenLength: 2 }).valid, false);
  assert.equal(validateSanitizerSpec({ type: "scrubText", dropDigits: "yes" }).valid, false);
  assert.equal(validateSanitizerSpec({ type: "scrubText", bogus: true }).valid, false);

  // Semantic scrubbing keeps short words, drops digits/punctuation/caps, caps tokens
  assert.equal(
    sanitizeValue("How to pin Python notebooks?! 12345 extra words here", "scrubText"),
    "how to pin python"
  );
  assert.equal(
    sanitizeValue("trackables-config v2", { type: "scrubText", dropDigits: true }),
    "trackables-config"
  );
  assert.equal(
    sanitizeValue("trackables-config v2", { type: "scrubText", dropDigits: false }),
    "trackables-config v2"
  );

  // Fail-closed on PII, URLs, tokens, phones, IPs, empty
  assert.equal(sanitizeValue("alice@example.com search", "scrubText"), null);
  assert.equal(sanitizeValue("https://internal.corp/secret", "scrubText"), null);
  assert.equal(sanitizeValue("sk_live_abcdefgh1234", "scrubText"), null);
  assert.equal(sanitizeValue("call 555-123-4567 now", "scrubText"), null);
  assert.equal(sanitizeValue("192.168.1.42", "scrubText"), null);
  assert.equal(sanitizeValue("   ", "scrubText"), null);

  // Per-trackable unlinkIdentity validation
  const okCfg = makeBaseConfig({
    trackables: [
      {
        ctxId: "ctx-search-zero-hit",
        surface: "search.html",
        trigger: "code",
        selector: null,
        jsEvent: null,
        policy: "data",
        dataFields: ["phrase"],
        sanitizers: { phrase: { type: "scrubText", maxTokens: 3 } },
        unlinkIdentity: true,
        cbs: 16
      }
    ]
  });
  assert.equal(validateConfig(okCfg, { requireCodeSanitizers: true }).valid, true);

  const badCfg = makeBaseConfig({
    trackables: [
      {
        ctxId: "ctx-bad-unlink",
        surface: "*",
        trigger: "load",
        selector: "document",
        jsEvent: null,
        policy: "count",
        unlinkIdentity: "yes",
        cbs: null
      }
    ]
  });
  const badRes = validateConfig(badCfg);
  assert.equal(badRes.valid, false);
  assert.ok(badRes.errors.some((e) => e.code === "INVALID_UNLINK_IDENTITY"));
});
