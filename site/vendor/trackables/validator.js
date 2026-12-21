import { validateSanitizerSpec } from "./sanitizers.js";

export const SCHEMA_VERSION = 2;
export const CTX_ID_PATTERN = /^[a-z][a-z0-9-]{1,62}$/;
export const UUID_V4_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const MAX_PAYLOAD_PROPERTIES = 8;
export const MAX_PAYLOAD_STRING_LENGTH = 512;

export const VALID_TRIGGERS = Object.freeze(["load", "event", "visible", "code"]);
export const VALID_POLICIES = Object.freeze(["count", "timestamp", "data"]);
export const VALID_IDENTITY_MODES = Object.freeze(["visit", "none", "custom"]);
export const DEFAULT_CODE_DATA_FIELDS = Object.freeze(["module", "fn"]);

const TOP_LEVEL_KEYS = new Set([
  "schemaVersion",
  "configVersion",
  "flushBatchSize",
  "flushIntervalMs",
  "identity",
  "trackables"
]);

const IDENTITY_KEYS = new Set(["mode", "storageKey"]);

const TRACKABLE_KEYS = new Set([
  "ctxId",
  "surface",
  "trigger",
  "selector",
  "jsEvent",
  "policy",
  "cbs",
  "propFields",
  "dataFields",
  "sanitizers",
  "unlinkIdentity"
]);

const EVENT_KEYS = new Set([
  "id",
  "ts",
  "visitId",
  "surface",
  "ctxId",
  "policy",
  "interacted",
  "truncatedCount",
  "observedAt",
  "payload",
  "meta"
]);

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function isIsoDateString(value) {
  if (typeof value !== "string" || value.length < 20) return false;
  const parsed = Date.parse(value);
  return !Number.isNaN(parsed) && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(value);
}

/**
 * Strip CSS attribute brackets `[...]` and pseudo-function arguments so tag/id/class matching
 * does not confuse attribute contents with selector targets.
 * @param {string} selector
 * @returns {string}
 */
export function stripSelectorAttributeBlocks(selector) {
  return String(selector).replace(/\[[^\]]*\]/g, "");
}

/**
 * Check whether a CSS selector explicitly targets `<input>` or `<textarea>` elements.
 * @param {string} selector
 * @returns {boolean}
 */
export function selectorTargetsFreeTextInput(selector) {
  const cleaned = stripSelectorAttributeBlocks(selector);
  return /(^|[\s,>+~])(input|textarea)(?=$|[\s,>+~.#:\[])/i.test(cleaned);
}

/**
 * Validate a `trackables-config` v2 object.
 * Fails closed: returns `{ valid: false, errors }` if any invariant is violated.
 *
 * @param {unknown} config
 * @param {{ forbidUnboundedCbs?: boolean, requireCodeSanitizers?: boolean }} [options]
 * @returns {{ valid: boolean, errors: Array<{ path: string, code: string, message: string }> }}
 */
export function validateConfig(config, options = {}) {
  const errors = [];
  const addError = (path, code, message) => {
    errors.push({ path, code, message });
  };

  if (!isPlainObject(config)) {
    addError("$", "INVALID_TYPE", "Config must be a plain JSON object.");
    return { valid: false, errors };
  }

  for (const key of Object.keys(config)) {
    if (!TOP_LEVEL_KEYS.has(key)) {
      addError(`$.${key}`, "ADDITIONAL_PROPERTY", `Unknown top-level property "${key}".`);
    }
  }

  if (config.schemaVersion !== SCHEMA_VERSION) {
    addError("$.schemaVersion", "INVALID_SCHEMA_VERSION", `schemaVersion must be ${SCHEMA_VERSION}.`);
  }

  if (!isNonEmptyString(config.configVersion)) {
    addError("$.configVersion", "INVALID_CONFIG_VERSION", "configVersion must be a non-empty string.");
  }

  if (config.flushBatchSize !== undefined) {
    if (!Number.isInteger(config.flushBatchSize) || config.flushBatchSize < 1) {
      addError("$.flushBatchSize", "INVALID_FLUSH_BATCH_SIZE", "flushBatchSize must be an integer >= 1.");
    }
  }

  if (config.flushIntervalMs !== undefined) {
    if (!Number.isInteger(config.flushIntervalMs) || config.flushIntervalMs < 0) {
      addError("$.flushIntervalMs", "INVALID_FLUSH_INTERVAL_MS", "flushIntervalMs must be an integer >= 0.");
    }
  }

  if (config.identity !== undefined) {
    if (!isPlainObject(config.identity)) {
      addError("$.identity", "INVALID_IDENTITY", "identity must be a plain object.");
    } else {
      for (const key of Object.keys(config.identity)) {
        if (!IDENTITY_KEYS.has(key)) {
          addError(`$.identity.${key}`, "ADDITIONAL_PROPERTY", `Unknown identity property "${key}".`);
        }
      }
      if (config.identity.mode !== undefined && !VALID_IDENTITY_MODES.includes(config.identity.mode)) {
        addError(
          "$.identity.mode",
          "INVALID_IDENTITY_MODE",
          `identity.mode must be one of: ${VALID_IDENTITY_MODES.join(", ")}.`
        );
      }
      if (config.identity.storageKey !== undefined && !isNonEmptyString(config.identity.storageKey)) {
        addError("$.identity.storageKey", "INVALID_STORAGE_KEY", "identity.storageKey must be a non-empty string.");
      }
    }
  }

  if (!Array.isArray(config.trackables) || config.trackables.length === 0) {
    addError("$.trackables", "INVALID_TRACKABLES", "trackables must be a non-empty array.");
    return { valid: false, errors };
  }

  const seenCtxIds = new Set();

  config.trackables.forEach((item, index) => {
    const prefix = `$.trackables[${index}]`;
    if (!isPlainObject(item)) {
      addError(prefix, "INVALID_TYPE", "Trackable entry must be a plain object.");
      return;
    }

    for (const key of Object.keys(item)) {
      if (!TRACKABLE_KEYS.has(key)) {
        addError(`${prefix}.${key}`, "ADDITIONAL_PROPERTY", `Unknown trackable property "${key}".`);
      }
    }

    const requiredKeys = ["ctxId", "surface", "trigger", "selector", "jsEvent", "policy", "cbs"];
    for (const req of requiredKeys) {
      if (!Object.hasOwn(item, req)) {
        addError(`${prefix}.${req}`, "MISSING_REQUIRED", `Missing required property "${req}".`);
      }
    }

    // ctxId
    if (typeof item.ctxId !== "string" || !CTX_ID_PATTERN.test(item.ctxId)) {
      addError(
        `${prefix}.ctxId`,
        "INVALID_CTX_ID",
        `ctxId must match ${CTX_ID_PATTERN.toString()}.`
      );
    } else if (seenCtxIds.has(item.ctxId)) {
      addError(`${prefix}.ctxId`, "DUPLICATE_CTX_ID", `Duplicate ctxId "${item.ctxId}".`);
    } else {
      seenCtxIds.add(item.ctxId);
    }

    // surface
    if (!isNonEmptyString(item.surface)) {
      addError(`${prefix}.surface`, "INVALID_SURFACE", 'surface must be "*" or a non-empty surface identifier.');
    }

    // optional per-trackable identity unlinking
    if (item.unlinkIdentity !== undefined && typeof item.unlinkIdentity !== "boolean") {
      addError(
        `${prefix}.unlinkIdentity`,
        "INVALID_UNLINK_IDENTITY",
        "unlinkIdentity must be a boolean when provided."
      );
    }

    // trigger / selector / jsEvent matrix
    if (!VALID_TRIGGERS.includes(item.trigger)) {
      addError(
        `${prefix}.trigger`,
        "INVALID_TRIGGER",
        `trigger must be one of: ${VALID_TRIGGERS.join(", ")}.`
      );
    } else if (item.trigger === "load") {
      if (item.selector !== "document") {
        addError(
          `${prefix}.selector`,
          "INVALID_LOAD_SELECTOR",
          'selector must be "document" when trigger is "load".'
        );
      }
      if (item.jsEvent !== null) {
        addError(
          `${prefix}.jsEvent`,
          "FORBIDDEN_JS_EVENT",
          'jsEvent must be null when trigger is "load".'
        );
      }
    } else if (item.trigger === "visible") {
      if (!isNonEmptyString(item.selector) || item.selector === "document") {
        addError(
          `${prefix}.selector`,
          "INVALID_VISIBLE_SELECTOR",
          'selector must be a non-empty CSS selector (not "document") when trigger is "visible".'
        );
      }
      if (item.jsEvent !== null) {
        addError(
          `${prefix}.jsEvent`,
          "FORBIDDEN_JS_EVENT",
          'jsEvent must be null when trigger is "visible".'
        );
      }
    } else if (item.trigger === "event") {
      if (!isNonEmptyString(item.selector) || item.selector === "document") {
        addError(
          `${prefix}.selector`,
          "INVALID_EVENT_SELECTOR",
          'selector must be a non-empty CSS selector (not "document") when trigger is "event".'
        );
      }
      if (!isNonEmptyString(item.jsEvent)) {
        addError(
          `${prefix}.jsEvent`,
          "MISSING_JS_EVENT",
          'jsEvent must be a non-empty DOM event name when trigger is "event".'
        );
      }
    } else if (item.trigger === "code") {
      if (item.selector !== null) {
        addError(
          `${prefix}.selector`,
          "INVALID_CODE_SELECTOR",
          'selector must be null when trigger is "code".'
        );
      }
      if (item.jsEvent !== null) {
        addError(
          `${prefix}.jsEvent`,
          "FORBIDDEN_JS_EVENT",
          'jsEvent must be null when trigger is "code".'
        );
      }
      if (item.propFields !== undefined) {
        addError(
          `${prefix}.propFields`,
          "FORBIDDEN_PROP_FIELDS_ON_CODE",
          'propFields is forbidden when trigger is "code" (use dataFields for programmatic state).'
        );
      }
    }

    // policy / cbs / propFields / dataFields / sanitizers matrix
    if (!VALID_POLICIES.includes(item.policy)) {
      addError(
        `${prefix}.policy`,
        "INVALID_POLICY",
        `policy must be one of: ${VALID_POLICIES.join(", ")}.`
      );
    } else if (item.policy === "count") {
      if (item.cbs !== null) {
        addError(`${prefix}.cbs`, "INVALID_COUNT_CBS", 'cbs must be null when policy is "count".');
      }
      if (item.propFields !== undefined) {
        addError(`${prefix}.propFields`, "FORBIDDEN_PROP_FIELDS", 'propFields is forbidden when policy is "count".');
      }
      if (item.dataFields !== undefined) {
        addError(`${prefix}.dataFields`, "FORBIDDEN_DATA_FIELDS", 'dataFields is forbidden when policy is "count".');
      }
      if (item.sanitizers !== undefined) {
        addError(`${prefix}.sanitizers`, "FORBIDDEN_SANITIZERS", 'sanitizers is forbidden when policy is "count".');
      }
    } else if (item.policy === "timestamp") {
      const cbsValid =
        (Number.isInteger(item.cbs) && item.cbs >= 1) ||
        (item.cbs === -1 && !options.forbidUnboundedCbs);
      if (!cbsValid) {
        addError(
          `${prefix}.cbs`,
          "INVALID_CBS",
          options.forbidUnboundedCbs
            ? 'cbs must be an integer >= 1 when policy is "timestamp".'
            : 'cbs must be an integer >= 1 or -1 when policy is "timestamp".'
        );
      }
      if (item.propFields !== undefined) {
        addError(`${prefix}.propFields`, "FORBIDDEN_PROP_FIELDS", 'propFields is forbidden when policy is "timestamp".');
      }
      if (item.dataFields !== undefined) {
        addError(`${prefix}.dataFields`, "FORBIDDEN_DATA_FIELDS", 'dataFields is forbidden when policy is "timestamp".');
      }
      if (item.sanitizers !== undefined) {
        addError(`${prefix}.sanitizers`, "FORBIDDEN_SANITIZERS", 'sanitizers is forbidden when policy is "timestamp".');
      }
    } else if (item.policy === "data") {
      const cbsValid =
        (Number.isInteger(item.cbs) && item.cbs >= 1) ||
        (item.cbs === -1 && !options.forbidUnboundedCbs);
      if (!cbsValid) {
        addError(
          `${prefix}.cbs`,
          "INVALID_CBS",
          options.forbidUnboundedCbs
            ? 'cbs must be an integer >= 1 when policy is "data".'
            : 'cbs must be an integer >= 1 or -1 when policy is "data".'
        );
      }

      const hasProp = item.propFields !== undefined;
      const hasData = item.dataFields !== undefined;
      const usesDefaultCodeDataFields = item.trigger === "code" && !hasProp && !hasData;
      if (!hasProp && !hasData && !usesDefaultCodeDataFields) {
        addError(
          prefix,
          "MISSING_DATA_DECLARATION",
          'policy "data" requires at least one of propFields or dataFields.'
        );
      }

      const declaredFields = new Set(usesDefaultCodeDataFields ? DEFAULT_CODE_DATA_FIELDS : []);

      if (hasProp) {
        if (!Array.isArray(item.propFields) || item.propFields.length === 0) {
          addError(`${prefix}.propFields`, "INVALID_PROP_FIELDS", "propFields must be a non-empty array of strings.");
        } else {
          const seenProps = new Set();
          item.propFields.forEach((f, fi) => {
            if (!isNonEmptyString(f)) {
              addError(`${prefix}.propFields[${fi}]`, "INVALID_PROP_FIELD", "Field name must be a non-empty string.");
            } else if (seenProps.has(f)) {
              addError(`${prefix}.propFields[${fi}]`, "DUPLICATE_FIELD", `Duplicate propField "${f}".`);
            } else {
              seenProps.add(f);
              declaredFields.add(f);
            }
          });
        }
      }

      if (hasData) {
        if (!Array.isArray(item.dataFields) || item.dataFields.length === 0) {
          addError(`${prefix}.dataFields`, "INVALID_DATA_FIELDS", "dataFields must be a non-empty array of strings.");
        } else {
          const seenData = new Set();
          item.dataFields.forEach((f, fi) => {
            if (!isNonEmptyString(f)) {
              addError(`${prefix}.dataFields[${fi}]`, "INVALID_DATA_FIELD", "Field name must be a non-empty string.");
            } else if (seenData.has(f)) {
              addError(`${prefix}.dataFields[${fi}]`, "DUPLICATE_FIELD", `Duplicate dataField "${f}".`);
            } else {
              seenData.add(f);
              declaredFields.add(f);
            }
          });
        }
      }

      if (item.sanitizers !== undefined) {
        if (!isPlainObject(item.sanitizers)) {
          addError(`${prefix}.sanitizers`, "INVALID_SANITIZERS", "sanitizers must be a plain object.");
        } else {
          for (const [field, spec] of Object.entries(item.sanitizers)) {
            if (!declaredFields.has(field)) {
              addError(
                `${prefix}.sanitizers.${field}`,
                "UNDECLARED_SANITIZER_FIELD",
                `Sanitizer declared for "${field}", which is not listed in propFields or dataFields.`
              );
            }
            const res = validateSanitizerSpec(spec);
            if (!res.valid) {
              addError(`${prefix}.sanitizers.${field}`, "INVALID_SANITIZER_SPEC", res.error);
            }
          }
        }
      }

      // Free-text input `.value` static guard
      if (
        Array.isArray(item.propFields) &&
        item.propFields.includes("value") &&
        typeof item.selector === "string" &&
        selectorTargetsFreeTextInput(item.selector) &&
        (!isPlainObject(item.sanitizers) || !Object.hasOwn(item.sanitizers, "value"))
      ) {
        addError(
          `${prefix}.sanitizers`,
          "UNSANITIZED_INPUT_VALUE",
          'Reading ".value" from <input> or <textarea> requires a declared sanitizer for "value".'
        );
      }

      // Opt-in strict mode: require declared sanitizers on every dataField of `trigger: "code"`
      if (options.requireCodeSanitizers && item.trigger === "code") {
        const effectiveCodeFields = Array.isArray(item.dataFields)
          ? item.dataFields
          : DEFAULT_CODE_DATA_FIELDS;
        for (const field of effectiveCodeFields) {
          if (!isPlainObject(item.sanitizers) || !Object.hasOwn(item.sanitizers, field)) {
            addError(
              `${prefix}.sanitizers.${field}`,
              "UNSANITIZED_CODE_DATA_FIELD",
              `Strict mode requires a declared sanitizer for code dataField "${field}".`
            );
          }
        }
      }
    }
  });

  return { valid: errors.length === 0, errors };
}

/**
 * Validate a `trackables-event` v2 record.
 * Enforces privacy-by-construction (no `payload` key for count/timestamp, payload bounds for data).
 *
 * @param {unknown} event
 * @returns {{ valid: boolean, errors: Array<{ path: string, code: string, message: string }> }}
 */
export function validateEvent(event) {
  const errors = [];
  const addError = (path, code, message) => {
    errors.push({ path, code, message });
  };

  if (!isPlainObject(event)) {
    addError("$", "INVALID_TYPE", "Event must be a plain object.");
    return { valid: false, errors };
  }

  for (const key of Object.keys(event)) {
    if (!EVENT_KEYS.has(key)) {
      addError(`$.${key}`, "ADDITIONAL_PROPERTY", `Unknown event property "${key}".`);
    }
  }

  if (typeof event.id !== "string" || !UUID_V4_PATTERN.test(event.id)) {
    addError("$.id", "INVALID_ID", "id must be a valid UUIDv4 string.");
  }

  if (!isIsoDateString(event.ts)) {
    addError("$.ts", "INVALID_TS", "ts must be an ISO 8601 date-time string.");
  }

  if (event.visitId !== null && (typeof event.visitId !== "string" || !UUID_V4_PATTERN.test(event.visitId))) {
    addError("$.visitId", "INVALID_VISIT_ID", "visitId must be a valid UUIDv4 string or null.");
  }

  if (!isNonEmptyString(event.surface)) {
    addError("$.surface", "INVALID_SURFACE", "surface must be a non-empty string.");
  }

  if (typeof event.ctxId !== "string" || !CTX_ID_PATTERN.test(event.ctxId)) {
    addError("$.ctxId", "INVALID_CTX_ID", `ctxId must match ${CTX_ID_PATTERN.toString()}.`);
  }

  if (!VALID_POLICIES.includes(event.policy)) {
    addError("$.policy", "INVALID_POLICY", `policy must be one of: ${VALID_POLICIES.join(", ")}.`);
  }

  if (typeof event.interacted !== "boolean") {
    addError("$.interacted", "INVALID_INTERACTED", "interacted must be a boolean.");
  }

  if (!Number.isInteger(event.truncatedCount) || event.truncatedCount < 0) {
    addError("$.truncatedCount", "INVALID_TRUNCATED_COUNT", "truncatedCount must be an integer >= 0.");
  }

  if (!isIsoDateString(event.observedAt)) {
    addError("$.observedAt", "INVALID_OBSERVED_AT", "observedAt must be an ISO 8601 date-time string.");
  }

  if (!isPlainObject(event.meta)) {
    addError("$.meta", "INVALID_META", "meta must be a plain object.");
  }

  const hasPayload = Object.hasOwn(event, "payload");

  if (event.policy === "count" || event.policy === "timestamp") {
    if (hasPayload) {
      addError(
        "$.payload",
        "PAYLOAD_FORBIDDEN",
        `payload key MUST NOT be present when policy is "${event.policy}".`
      );
    }
  } else if (event.policy === "data") {
    if (!hasPayload || !isPlainObject(event.payload)) {
      addError("$.payload", "MISSING_PAYLOAD", 'payload must be a plain object when policy is "data".');
    } else {
      const entries = Object.entries(event.payload);
      if (entries.length > MAX_PAYLOAD_PROPERTIES) {
        addError(
          "$.payload",
          "PAYLOAD_TOO_MANY_KEYS",
          `payload must have at most ${MAX_PAYLOAD_PROPERTIES} properties.`
        );
      }
      for (const [k, v] of entries) {
        if (typeof v === "string") {
          if (v.length > MAX_PAYLOAD_STRING_LENGTH) {
            addError(
              `$.payload.${k}`,
              "PAYLOAD_STRING_TOO_LONG",
              `payload.${k} exceeds max length of ${MAX_PAYLOAD_STRING_LENGTH} characters.`
            );
          }
        } else if (typeof v === "number") {
          if (!Number.isFinite(v)) {
            addError(`$.payload.${k}`, "INVALID_PAYLOAD_VALUE", `payload.${k} must be a finite number.`);
          }
        } else if (typeof v !== "boolean" && v !== null) {
          addError(
            `$.payload.${k}`,
            "INVALID_PAYLOAD_VALUE",
            `payload.${k} must be a string, finite number, boolean, or null.`
          );
        }
      }
    }
  }

  return { valid: errors.length === 0, errors };
}
