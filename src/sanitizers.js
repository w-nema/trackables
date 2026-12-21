/**
 * Privacy-preserving value sanitizers and zero-dependency synchronous SHA-256.
 * Works identically in browsers and Node.js with zero external dependencies.
 */

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);

const DEFAULT_LENGTH_BUCKETS = [0, 5, 20, 100];
export const SANITIZER_TYPES = Object.freeze([
  "allowlist",
  "lengthBucket",
  "nonEmpty",
  "hashPrefix",
  "scrubText"
]);

function utf8Bytes(str) {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(str);
  }
  const bytes = [];
  for (let i = 0; i < str.length; i++) {
    let code = str.charCodeAt(i);
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(++i);
      code = 0x10000 + (((code & 0x3ff) << 10) | (next & 0x3ff));
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f)
      );
    } else {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
  }
  return new Uint8Array(bytes);
}

function rotr(value, bits) {
  return (value >>> bits) | (value << (32 - bits));
}

/**
 * Compute lowercase hex SHA-256 digest of a UTF-8 string synchronously.
 * @param {string} input
 * @returns {string}
 */
export function sha256Hex(input) {
  const bytes = utf8Bytes(String(input));
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;

  const view = new DataView(padded.buffer);
  const highBits = Math.floor(bitLen / 0x100000000);
  const lowBits = bitLen >>> 0;
  view.setUint32(paddedLen - 8, highBits, false);
  view.setUint32(paddedLen - 4, lowBits, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((n) => n.toString(16).padStart(8, "0"))
    .join("");
}

/**
 * Validate a sanitizer specification (shorthand string or structured object).
 * @param {unknown} spec
 * @returns {{ valid: boolean, error?: string }}
 */
export function validateSanitizerSpec(spec) {
  if (typeof spec === "string") {
    if (SANITIZER_TYPES.includes(spec)) {
      return { valid: true };
    }
    return {
      valid: false,
      error: `Unknown sanitizer "${spec}". Expected one of: ${SANITIZER_TYPES.join(", ")}.`
    };
  }

  if (spec === null || typeof spec !== "object" || Array.isArray(spec)) {
    return { valid: false, error: "Sanitizer spec must be a string or plain object." };
  }

  const keys = Object.keys(spec);
  const { type } = spec;

  if (typeof type !== "string" || !SANITIZER_TYPES.includes(type)) {
    return {
      valid: false,
      error: `Invalid sanitizer.type "${String(type)}". Expected one of: ${SANITIZER_TYPES.join(", ")}.`
    };
  }

  if (type === "allowlist") {
    const allowedKeys = new Set(["type", "values", "fallback"]);
    for (const k of keys) {
      if (!allowedKeys.has(k)) {
        return { valid: false, error: `Unknown property "${k}" on allowlist sanitizer.` };
      }
    }
    if (!Array.isArray(spec.values) || !spec.values.every((v) => typeof v === "string")) {
      return { valid: false, error: 'allowlist sanitizer requires "values" to be an array of strings.' };
    }
    if (spec.fallback !== undefined && spec.fallback !== null && typeof spec.fallback !== "string") {
      return { valid: false, error: 'allowlist sanitizer "fallback" must be a string or null.' };
    }
    return { valid: true };
  }

  if (type === "lengthBucket") {
    const allowedKeys = new Set(["type", "buckets"]);
    for (const k of keys) {
      if (!allowedKeys.has(k)) {
        return { valid: false, error: `Unknown property "${k}" on lengthBucket sanitizer.` };
      }
    }
    if (spec.buckets !== undefined) {
      if (
        !Array.isArray(spec.buckets) ||
        spec.buckets.length === 0 ||
        !spec.buckets.every((n) => Number.isInteger(n) && n >= 0)
      ) {
        return {
          valid: false,
          error: 'lengthBucket sanitizer "buckets" must be a non-empty array of integers >= 0.'
        };
      }
    }
    return { valid: true };
  }

  if (type === "nonEmpty") {
    for (const k of keys) {
      if (k !== "type") {
        return { valid: false, error: `Unknown property "${k}" on nonEmpty sanitizer.` };
      }
    }
    return { valid: true };
  }

  if (type === "hashPrefix") {
    const allowedKeys = new Set(["type", "length", "salt"]);
    for (const k of keys) {
      if (!allowedKeys.has(k)) {
        return { valid: false, error: `Unknown property "${k}" on hashPrefix sanitizer.` };
      }
    }
    if (
      spec.length !== undefined &&
      (!Number.isInteger(spec.length) || spec.length < 4 || spec.length > 32)
    ) {
      return {
        valid: false,
        error: 'hashPrefix sanitizer "length" must be an integer between 4 and 32.'
      };
    }
    if (spec.salt !== undefined && typeof spec.salt !== "string") {
      return { valid: false, error: 'hashPrefix sanitizer "salt" must be a string.' };
    }
    return { valid: true };
  }

  if (type === "scrubText") {
    const allowedKeys = new Set(["type", "maxTokens", "maxTokenLength", "dropDigits", "lowercase"]);
    for (const k of keys) {
      if (!allowedKeys.has(k)) {
        return { valid: false, error: `Unknown property "${k}" on scrubText sanitizer.` };
      }
    }
    if (
      spec.maxTokens !== undefined &&
      (!Number.isInteger(spec.maxTokens) || spec.maxTokens < 1 || spec.maxTokens > 10)
    ) {
      return {
        valid: false,
        error: 'scrubText sanitizer "maxTokens" must be an integer between 1 and 10.'
      };
    }
    if (
      spec.maxTokenLength !== undefined &&
      (!Number.isInteger(spec.maxTokenLength) || spec.maxTokenLength < 4 || spec.maxTokenLength > 64)
    ) {
      return {
        valid: false,
        error: 'scrubText sanitizer "maxTokenLength" must be an integer between 4 and 64.'
      };
    }
    if (spec.dropDigits !== undefined && typeof spec.dropDigits !== "boolean") {
      return { valid: false, error: 'scrubText sanitizer "dropDigits" must be a boolean.' };
    }
    if (spec.lowercase !== undefined && typeof spec.lowercase !== "boolean") {
      return { valid: false, error: 'scrubText sanitizer "lowercase" must be a boolean.' };
    }
    return { valid: true };
  }

  return { valid: false, error: `Unsupported sanitizer type "${type}".` };
}

/**
 * Apply a declared sanitizer spec to a raw field value.
 * @param {unknown} rawValue
 * @param {string | Record<string, unknown>} spec
 * @returns {string | number | boolean | null}
 */
export function sanitizeValue(rawValue, spec) {
  const normalized = typeof spec === "string" ? { type: spec } : spec;
  const type = normalized?.type;

  if (type === "allowlist") {
    const fallback = normalized.fallback !== undefined ? normalized.fallback : "__other__";
    if (!Array.isArray(normalized.values) || rawValue === null || rawValue === undefined) {
      return fallback;
    }
    const candidate = String(rawValue);
    return normalized.values.includes(candidate) ? candidate : fallback;
  }

  if (type === "lengthBucket") {
    const len = rawValue === null || rawValue === undefined ? 0 : String(rawValue).length;
    const rawBuckets = Array.isArray(normalized.buckets) && normalized.buckets.length > 0
      ? normalized.buckets
      : DEFAULT_LENGTH_BUCKETS;
    const sorted = [...new Set(rawBuckets)].sort((a, b) => a - b);

    let prev = null;
    for (const upper of sorted) {
      if (len <= upper) {
        if (prev === null) {
          return upper === 0 ? "0" : `0-${upper}`;
        }
        return `${prev + 1}-${upper}`;
      }
      prev = upper;
    }
    return `${sorted[sorted.length - 1] + 1}+`;
  }

  if (type === "nonEmpty") {
    return rawValue !== null && rawValue !== undefined && String(rawValue).trim().length > 0;
  }

  if (type === "hashPrefix") {
    const length = Number.isInteger(normalized.length)
      ? Math.max(4, Math.min(32, normalized.length))
      : 8;
    const salt = typeof normalized.salt === "string" ? normalized.salt : "";
    const text = rawValue === null || rawValue === undefined ? "" : String(rawValue);
    return sha256Hex(`${salt}${text}`).slice(0, length);
  }

  if (type === "scrubText") {
    if (rawValue === null || rawValue === undefined) {
      return null;
    }
    const text = String(rawValue).trim();
    if (text.length === 0) {
      return null;
    }
    if (detectPiiPattern(text).matched || SCRUB_FORBIDDEN_PATTERN.test(text)) {
      return null;
    }

    const maxTokens = Number.isInteger(normalized.maxTokens)
      ? Math.max(1, Math.min(10, normalized.maxTokens))
      : 4;
    const maxTokenLength = Number.isInteger(normalized.maxTokenLength)
      ? Math.max(4, Math.min(64, normalized.maxTokenLength))
      : 24;
    const dropDigits = normalized.dropDigits !== undefined ? Boolean(normalized.dropDigits) : true;
    const lowercase = normalized.lowercase !== undefined ? Boolean(normalized.lowercase) : true;

    const tokens = [];
    for (const rawTok of text.replace(/[^A-Za-z0-9\s-]/g, " ").split(/\s+/)) {
      const cleaned = rawTok.replace(/^-+|-+$/g, "");
      if (cleaned.length < 2 || cleaned.length > maxTokenLength) continue;
      if (dropDigits && /\d/.test(cleaned)) continue;
      tokens.push(lowercase ? cleaned.toLowerCase() : cleaned);
      if (tokens.length >= maxTokens) break;
    }
    return tokens.length > 0 ? tokens.join(" ") : null;
  }

  throw new Error(`Unsupported sanitizer type: ${String(type)}`);
}

const SCRUB_FORBIDDEN_PATTERN =
  /(?:https?:\/\/|www\.|mailto:|bearer\s+[A-Za-z0-9._-]{8,}|\b(?:sk|pk|ghp|gho|AIza)[A-Za-z0-9_-]{8,}\b|\b(?:\d{1,3}\.){3}\d{1,3}\b|\+?\d[\d\s().-]{8,}\d)/i;

const PII_PATTERNS = [
  { name: "email", regex: /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i },
  { name: "jwt", regex: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}\b/ },
  { name: "ssn", regex: /\b\d{3}-\d{2}-\d{4}\b/ },
  {
    name: "secret-query-param",
    regex: /[?&](?:email|e-mail|token|access_token|id_token|auth|api_?key|password|passwd|pwd|secret|ssn)=/i
  }
];

/**
 * Defense-in-depth detector for high-confidence structured PII patterns inside unsanitized strings.
 * Note: regex detection is a safety net, not a proof against arbitrary free-text names—use declared
 * sanitizers (`allowlist`, `lengthBucket`, `nonEmpty`, `hashPrefix`) for deterministic guarantees.
 *
 * @param {unknown} value
 * @returns {{ matched: boolean, pattern: string | null }}
 */
export function detectPiiPattern(value) {
  if (typeof value !== "string" || value.length === 0) {
    return { matched: false, pattern: null };
  }
  for (const { name, regex } of PII_PATTERNS) {
    if (regex.test(value)) {
      return { matched: true, pattern: name };
    }
  }
  return { matched: false, pattern: null };
}

