import type { ValidationError } from "./index.js";

export interface SelectorTokens {
  ids: string[];
  classes: string[];
  tags: string[];
}

export interface ParsedHtmlSurface {
  ids: Set<string>;
  classes: Set<string>;
  freeTextInputs: Array<{ tag: string; id: string | null; classes: Set<string> }>;
}

export interface LintReport {
  ok: boolean;
  summary: {
    trackablesChecked: number;
    surfacesDiscovered: number;
    errorCount: number;
  };
  errors: ValidationError[];
}

export function extractSelectorTokens(selector: string): SelectorTokens;
export function parseHtmlSurface(html: string): ParsedHtmlSurface;
export function discoverHtmlSurfaces(
  siteRoot: string
): Map<string, { filePath: string; parsed: ParsedHtmlSurface }>;
export function resolveLiteralSurfaceFile(
  literalSurface: string,
  surfaces: Map<string, { filePath: string; parsed: ParsedHtmlSurface }>
): string | null;
export function lintTrackables(params: {
  config: unknown;
  siteRoot?: string | null;
  validationOptions?: { forbidUnboundedCbs?: boolean; requireCodeSanitizers?: boolean };
}): LintReport;
export function lintConfigFile(params: {
  configPath: string;
  siteRoot?: string | null;
  validationOptions?: { forbidUnboundedCbs?: boolean; requireCodeSanitizers?: boolean };
}): LintReport;
