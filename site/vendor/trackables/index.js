export {
  DEFAULT_FLUSH_BATCH_SIZE,
  DEFAULT_FLUSH_INTERVAL_MS,
  DEFAULT_IDENTITY_STORAGE_KEY,
  NON_BUBBLING_EVENTS,
  createCollector,
  generateUuidV4,
  resolveSurface
} from "./trackables.js";

export {
  CTX_ID_PATTERN,
  DEFAULT_CODE_DATA_FIELDS,
  MAX_PAYLOAD_PROPERTIES,
  MAX_PAYLOAD_STRING_LENGTH,
  SCHEMA_VERSION,
  UUID_V4_PATTERN,
  VALID_IDENTITY_MODES,
  VALID_POLICIES,
  VALID_TRIGGERS,
  selectorTargetsFreeTextInput,
  stripSelectorAttributeBlocks,
  validateConfig,
  validateEvent
} from "./validator.js";

export {
  SANITIZER_TYPES,
  detectPiiPattern,
  sanitizeValue,
  sha256Hex,
  validateSanitizerSpec
} from "./sanitizers.js";

export {
  createBeaconTransport,
  createConsoleTransport,
  createFetchTransport,
  createMemoryTransport
} from "./transports.js";
