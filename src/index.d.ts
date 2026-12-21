export type TrackableTrigger = "load" | "event" | "visible" | "code";
export type TrackablePolicy = "count" | "timestamp" | "data";
export type IdentityMode = "visit" | "none" | "custom";

export type SanitizerSpec =
  | "allowlist"
  | "lengthBucket"
  | "nonEmpty"
  | "hashPrefix"
  | "scrubText"
  | { type: "allowlist"; values: string[]; fallback?: string | null }
  | { type: "lengthBucket"; buckets?: number[] }
  | { type: "nonEmpty" }
  | { type: "hashPrefix"; length?: number; salt?: string }
  | {
      type: "scrubText";
      maxTokens?: number;
      maxTokenLength?: number;
      dropDigits?: boolean;
      lowercase?: boolean;
    };

export interface TrackableDefinition {
  ctxId: string;
  surface: string;
  trigger: TrackableTrigger;
  selector: string | null;
  jsEvent: string | null;
  policy: TrackablePolicy;
  cbs: number | null;
  propFields?: string[];
  dataFields?: string[];
  sanitizers?: Record<string, SanitizerSpec>;
  unlinkIdentity?: boolean;
}

export interface TrackablesIdentityConfig {
  mode?: IdentityMode;
  storageKey?: string;
}

export interface TrackablesConfig {
  schemaVersion: 2;
  configVersion: string;
  flushBatchSize?: number;
  flushIntervalMs?: number;
  identity?: TrackablesIdentityConfig;
  trackables: TrackableDefinition[];
}

export type PayloadPrimitive = string | number | boolean | null;

export interface TrackablesEvent {
  id: string;
  ts: string;
  visitId: string | null;
  surface: string;
  ctxId: string;
  policy: TrackablePolicy;
  interacted: boolean;
  truncatedCount: number;
  observedAt: string;
  payload?: Record<string, PayloadPrimitive>;
  meta: Record<string, unknown>;
}

export interface ValidationError {
  path: string;
  code: string;
  message: string;
}

export interface ValidationResult {
  valid: boolean;
  errors: ValidationError[];
}

export interface TransportContext {
  reason?: string;
  schemaVersion?: number;
  configVersion?: string | null;
  surface?: string;
  meta?: Record<string, unknown>;
}

export interface TransportOutcome {
  ok: boolean;
  reason?: string;
  status?: number;
  method?: string;
  error?: unknown;
}

export type TransportFn = (
  batch: TrackablesEvent[],
  context?: TransportContext
) => TransportOutcome | boolean | Promise<TransportOutcome | boolean>;

export interface MemoryTransport extends TransportFn {
  batches: Array<{ events: TrackablesEvent[]; context: TransportContext }>;
  events: TrackablesEvent[];
  clear(): void;
}

export interface CollectorOptions {
  endpoint?: string;
  transport?: TransportFn;
  getIdentity?: () => string | null;
  getMeta?: (
    surface: string,
    context: { ctxId?: string; policy?: TrackablePolicy; trigger?: TrackableTrigger; reason?: string; batch?: boolean }
  ) => Record<string, unknown>;
  onEvent?: (event: TrackablesEvent) => void;
  onSanitizerDrop?: (info: {
    ctxId: string;
    field: string;
    tagName?: string;
    pattern?: string | null;
    reason: string;
  }) => void;
  validationOptions?: { forbidUnboundedCbs?: boolean; requireCodeSanitizers?: boolean };
  observeMutations?: boolean;
  headers?: Record<string, string>;
  document?: Document;
  window?: Window;
  location?: { pathname?: string };
  storage?: Storage;
  now?: () => Date;
  generateId?: () => string;
  fetchImpl?: typeof fetch;
  navigatorImpl?: { sendBeacon?: (url: string, data: BodyInit) => boolean };
  IntersectionObserver?: typeof IntersectionObserver;
  MutationObserver?: typeof MutationObserver;
}

export interface AttachResult {
  ok: boolean;
  bound: number;
  delegatedListeners: number;
  visibleObservers: number;
  loadRecorded: number;
  errors: ValidationError[];
}

export interface FlushResult {
  sent: boolean;
  reason?: string;
  count: number;
  batches?: number;
  buffered: number;
  error?: unknown;
}

export interface TrackableStats {
  ctxId: string;
  policy: TrackablePolicy;
  cbs: number | null;
  count: number;
  truncatedCount: number;
  retainedCount: number;
  entries: Array<{ observedAt: string; payload?: Record<string, PayloadPrimitive> }> | null;
}

export interface CodeLogResult {
  ok: boolean;
  reason?: "not-attached" | "unknown-ctx" | "not-code-trigger" | "surface-mismatch";
  event?: TrackablesEvent;
}

export interface Collector {
  attach(): AttachResult;
  detach(): void;
  flush(options?: { reason?: string; maxBatches?: number }): FlushResult | Promise<FlushResult>;
  codeLog(ctxId: string, data?: Record<string, unknown>): CodeLogResult;
  notifyRouteChange(nextLocation?: { pathname?: string }): { loadRecorded: number };
  getBuffer(): TrackablesEvent[];
  getStats(): Record<string, TrackableStats>;
  isAttached(): boolean;
  hasInteracted(): boolean;
  getVisitId(): string | null;
}

export const SCHEMA_VERSION: 2;
export const DEFAULT_FLUSH_BATCH_SIZE: number;
export const DEFAULT_FLUSH_INTERVAL_MS: number;
export const DEFAULT_IDENTITY_STORAGE_KEY: string;
export const MAX_PAYLOAD_PROPERTIES: number;
export const MAX_PAYLOAD_STRING_LENGTH: number;
export const CTX_ID_PATTERN: RegExp;
export const UUID_V4_PATTERN: RegExp;
export const VALID_TRIGGERS: readonly TrackableTrigger[];
export const VALID_POLICIES: readonly TrackablePolicy[];
export const VALID_IDENTITY_MODES: readonly IdentityMode[];
export const DEFAULT_CODE_DATA_FIELDS: readonly ["module", "fn"];
export const SANITIZER_TYPES: readonly string[];
export const NON_BUBBLING_EVENTS: ReadonlySet<string>;

export function createCollector(config: TrackablesConfig, options?: CollectorOptions): Collector;
export function resolveSurface(declared: string, location?: { pathname?: string } | null): string;
export function generateUuidV4(): string;

export function validateConfig(
  config: unknown,
  options?: { forbidUnboundedCbs?: boolean; requireCodeSanitizers?: boolean }
): ValidationResult;
export function validateEvent(event: unknown): ValidationResult;
export function stripSelectorAttributeBlocks(selector: string): string;
export function selectorTargetsFreeTextInput(selector: string): boolean;

export function validateSanitizerSpec(spec: unknown): { valid: boolean; error?: string };
export function sanitizeValue(rawValue: unknown, spec: SanitizerSpec): PayloadPrimitive;
export function detectPiiPattern(value: unknown): { matched: boolean; pattern: string | null };
export function sha256Hex(input: string): string;

export function createFetchTransport(
  endpoint: string,
  options?: { fetchImpl?: typeof fetch; headers?: Record<string, string>; keepalive?: boolean }
): TransportFn;
export function createBeaconTransport(
  endpoint: string,
  options?: {
    navigatorImpl?: { sendBeacon?: (url: string, data: BodyInit) => boolean };
    fetchImpl?: typeof fetch;
    headers?: Record<string, string>;
    contentType?: string;
  }
): TransportFn;
export function createConsoleTransport(logger?: Pick<Console, "info" | "log">): TransportFn;
export function createMemoryTransport(): MemoryTransport;
