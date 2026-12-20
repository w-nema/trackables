import fs from "node:fs";
import path from "node:path";
import { stripSelectorAttributeBlocks, validateConfig } from "./validator.js";

const IGNORED_DIRS = new Set(["node_modules", ".git", ".hg", ".svn"]);

/**
 * Extract `#id`, `.class`, and tag tokens from a CSS selector while ignoring `[...]` attribute blocks.
 * @param {string} selector
 * @returns {{ ids: string[], classes: string[], tags: string[] }}
 */
export function extractSelectorTokens(selector) {
  const cleaned = stripSelectorAttributeBlocks(selector);
  const ids = new Set();
  const classes = new Set();
  const tags = new Set();

  for (const match of cleaned.matchAll(/#([A-Za-z_-][A-Za-z0-9_-]*)/g)) {
    ids.add(match[1]);
  }

  for (const match of cleaned.matchAll(/\.([A-Za-z_-][A-Za-z0-9_-]*)/g)) {
    classes.add(match[1]);
  }

  // Strip pseudo-classes/elements before scanning tag names
  const withoutPseudos = cleaned.replace(/:{1,2}[A-Za-z-]+(\([^)]*\))?/g, " ");
  for (const segment of withoutPseudos.split(/[\s,>+~]+/)) {
    const tagMatch = segment.match(/^([A-Za-z][A-Za-z0-9-]*)/);
    if (tagMatch) {
      tags.add(tagMatch[1].toLowerCase());
    }
  }

  return {
    ids: [...ids],
    classes: [...classes],
    tags: [...tags]
  };
}

/**
 * Parse an HTML document string to extract declared `id`s, `class` names, and free-text input elements.
 * Comments, `<script>`, and `<style>` blocks are stripped first so dead markup/code strings
 * cannot hide dead selectors.
 *
 * @param {string} html
 * @returns {{
 *   ids: Set<string>,
 *   classes: Set<string>,
 *   freeTextInputs: Array<{ tag: string, id: string | null, classes: Set<string> }>
 * }}
 */
export function parseHtmlSurface(html) {
  const stripped = String(html)
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "");

  const ids = new Set();
  const classes = new Set();
  const freeTextInputs = [];

  const tagRegex = /<([A-Za-z][A-Za-z0-9-]*)(\s+(?:"[^"]*"|'[^']*'|[^>"'])*)?\s*\/?>/g;
  const attrRegex = /([A-Za-z_:][A-Za-z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

  for (const tagMatch of stripped.matchAll(tagRegex)) {
    const tag = tagMatch[1].toLowerCase();
    const attrsChunk = tagMatch[2] ?? "";

    let elId = null;
    const elClasses = new Set();

    if (attrsChunk) {
      for (const attrMatch of attrsChunk.matchAll(attrRegex)) {
        const attrName = attrMatch[1].toLowerCase();
        const attrVal = attrMatch[2] ?? attrMatch[3] ?? attrMatch[4] ?? "";
        if (attrName === "id" && attrVal.trim().length > 0) {
          elId = attrVal.trim();
          ids.add(elId);
        } else if (attrName === "class" && attrVal.trim().length > 0) {
          for (const cls of attrVal.trim().split(/\s+/)) {
            if (cls) {
              classes.add(cls);
              elClasses.add(cls);
            }
          }
        }
      }
    }

    if (tag === "input" || tag === "textarea") {
      freeTextInputs.push({ tag, id: elId, classes: elClasses });
    }
  }

  return { ids, classes, freeTextInputs };
}

/**
 * Recursively discover all `.html`/`.htm` files under `siteRoot`.
 * Returns a Map keyed by normalized POSIX relative path (e.g. `index.html`, `docs/guide.html`).
 *
 * @param {string} siteRoot
 * @returns {Map<string, { filePath: string, parsed: ReturnType<typeof parseHtmlSurface> }>}
 */
export function discoverHtmlSurfaces(siteRoot) {
  const resolvedRoot = path.resolve(siteRoot);
  const surfaces = new Map();

  function walk(dir) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name) || entry.name.startsWith(".")) continue;
        walk(path.join(dir, entry.name));
      } else if (entry.isFile() && /\.html?$/i.test(entry.name)) {
        const fullPath = path.join(dir, entry.name);
        const relPath = path.relative(resolvedRoot, fullPath).split(path.sep).join("/");
        const content = fs.readFileSync(fullPath, "utf8");
        surfaces.set(relPath, {
          filePath: fullPath,
          parsed: parseHtmlSurface(content)
        });
      }
    }
  }

  walk(resolvedRoot);
  return surfaces;
}

/**
 * Resolve a literal surface name (e.g. `index.html`, `/about`, `docs/`) against discovered surfaces.
 *
 * @param {string} literalSurface
 * @param {Map<string, { filePath: string, parsed: ReturnType<typeof parseHtmlSurface> }>} surfaces
 * @returns {string | null}
 */
export function resolveLiteralSurfaceFile(literalSurface, surfaces) {
  const normalized = literalSurface.replace(/^\/+/, "");
  const candidates = [];

  if (normalized === "" || literalSurface === "/") {
    candidates.push("index.html", "index.htm");
  } else if (normalized.endsWith("/")) {
    candidates.push(`${normalized}index.html`, `${normalized}index.htm`);
  } else {
    candidates.push(normalized);
    if (!/\.html?$/i.test(normalized)) {
      candidates.push(`${normalized}.html`, `${normalized}.htm`, `${normalized}/index.html`, `${normalized}/index.htm`);
    }
  }

  for (const candidate of candidates) {
    if (surfaces.has(candidate)) {
      return candidate;
    }
  }
  return null;
}

function selectorMatchesFreeTextElement(tokens, el) {
  if (tokens.ids.length > 0 && el.id && tokens.ids.includes(el.id)) {
    return true;
  }
  if (tokens.classes.length > 0 && tokens.classes.some((c) => el.classes.has(c))) {
    return true;
  }
  if (tokens.ids.length === 0 && tokens.classes.length === 0 && tokens.tags.includes(el.tag)) {
    return true;
  }
  return false;
}

/**
 * Lint a `trackables-config` v2 object against schema rules and (optionally) built HTML surfaces.
 *
 * @param {{
 *   config: unknown,
 *   siteRoot?: string | null,
 *   validationOptions?: { forbidUnboundedCbs?: boolean }
 * }} params
 */
export function lintTrackables({ config, siteRoot = null, validationOptions = {} }) {
  const schemaResult = validateConfig(config, validationOptions);
  const errors = [...schemaResult.errors];

  const trackables = Array.isArray(config?.trackables) ? config.trackables : [];
  let surfacesDiscovered = 0;

  if (siteRoot) {
    const resolvedRoot = path.resolve(siteRoot);
    if (!fs.existsSync(resolvedRoot) || !fs.statSync(resolvedRoot).isDirectory()) {
      errors.push({
        path: "$.siteRoot",
        code: "INVALID_SITE_ROOT",
        message: `Site root directory does not exist: ${resolvedRoot}`
      });
      return {
        ok: false,
        summary: {
          trackablesChecked: trackables.length,
          surfacesDiscovered: 0,
          errorCount: errors.length
        },
        errors
      };
    }

    const surfaces = discoverHtmlSurfaces(resolvedRoot);
    surfacesDiscovered = surfaces.size;

    if (surfaces.size === 0) {
      errors.push({
        path: "$.siteRoot",
        code: "NO_HTML_SURFACES",
        message: `No HTML surface files found under ${resolvedRoot}.`
      });
      return {
        ok: false,
        summary: {
          trackablesChecked: trackables.length,
          surfacesDiscovered: 0,
          errorCount: errors.length
        },
        errors
      };
    }

    const allSurfaceKeys = [...surfaces.keys()];

    trackables.forEach((item, index) => {
      if (!item || typeof item !== "object") return;
      const prefix = `$.trackables[${index}]`;

      if (typeof item.surface !== "string" || item.surface.trim().length === 0) {
        return;
      }

      let targetSurfaceKeys;
      if (item.surface === "*") {
        targetSurfaceKeys = allSurfaceKeys;
      } else {
        const resolvedKey = resolveLiteralSurfaceFile(item.surface, surfaces);
        if (!resolvedKey) {
          errors.push({
            path: `${prefix}.surface`,
            code: "MISSING_SURFACE",
            message: `Literal surface "${item.surface}" (ctxId="${item.ctxId ?? "?"}") does not exist in ${resolvedRoot}.`
          });
          return;
        }
        targetSurfaceKeys = [resolvedKey];
      }

      if ((item.trigger === "event" || item.trigger === "visible") && typeof item.selector === "string" && item.selector.trim().length > 0) {
        const tokens = extractSelectorTokens(item.selector);
        const targetSurfaces = targetSurfaceKeys.map((key) => surfaces.get(key).parsed);

        for (const idToken of tokens.ids) {
          const found = targetSurfaces.some((s) => s.ids.has(idToken));
          if (!found) {
            errors.push({
              path: `${prefix}.selector`,
              code: "DEAD_SELECTOR_ID",
              message: `Selector token "#${idToken}" in "${item.selector}" (ctxId="${item.ctxId}") was not found in target surface(s): ${targetSurfaceKeys.join(", ")}.`
            });
          }
        }

        for (const classToken of tokens.classes) {
          const found = targetSurfaces.some((s) => s.classes.has(classToken));
          if (!found) {
            errors.push({
              path: `${prefix}.selector`,
              code: "DEAD_SELECTOR_CLASS",
              message: `Selector token ".${classToken}" in "${item.selector}" (ctxId="${item.ctxId}") was not found in target surface(s): ${targetSurfaceKeys.join(", ")}.`
            });
          }
        }

        // Check whether selector matches an HTML <input>/<textarea> when reading `.value` without a sanitizer
        if (
          item.policy === "data" &&
          Array.isArray(item.propFields) &&
          item.propFields.includes("value") &&
          (!item.sanitizers || typeof item.sanitizers !== "object" || !Object.hasOwn(item.sanitizers, "value"))
        ) {
          const alreadyFlagged = errors.some(
            (e) => e.path === `${prefix}.sanitizers` && e.code === "UNSANITIZED_INPUT_VALUE"
          );
          if (!alreadyFlagged) {
            const matchedFreeText = targetSurfaces.some((s) =>
              s.freeTextInputs.some((el) => selectorMatchesFreeTextElement(tokens, el))
            );
            if (matchedFreeText) {
              errors.push({
                path: `${prefix}.sanitizers`,
                code: "UNSANITIZED_INPUT_VALUE",
                message: `Selector "${item.selector}" (ctxId="${item.ctxId}") targets an <input> or <textarea> and reads ".value" without a declared sanitizer.`
              });
            }
          }
        }
      }
    });
  }

  return {
    ok: errors.length === 0,
    summary: {
      trackablesChecked: trackables.length,
      surfacesDiscovered,
      errorCount: errors.length
    },
    errors
  };
}

/**
 * Convenience helper to load a JSON config file from disk and run `lintTrackables`.
 *
 * @param {{ configPath: string, siteRoot?: string | null, validationOptions?: { forbidUnboundedCbs?: boolean } }} params
 */
export function lintConfigFile({ configPath, siteRoot = null, validationOptions = {} }) {
  const resolvedConfig = path.resolve(configPath);
  const raw = fs.readFileSync(resolvedConfig, "utf8");
  const config = JSON.parse(raw);
  return lintTrackables({ config, siteRoot, validationOptions });
}
