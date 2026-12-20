#!/usr/bin/env node
/**
 * Syncs zero-dependency Layer 1 browser modules and JSON schemas into `site/vendor/trackables/`
 * so `site/` is 100% self-contained for static deployment (Cloudflare Pages, GitHub Pages, etc.).
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

const BROWSER_MODULES = [
  "index.js",
  "trackables.js",
  "validator.js",
  "sanitizers.js",
  "transports.js"
];

const SCHEMA_FILES = [
  "trackables-config-v2.schema.json",
  "trackables-event-v2.schema.json"
];

const vendorDir = path.join(repoRoot, "site", "vendor", "trackables");
const vendorSchemasDir = path.join(vendorDir, "schemas");

fs.mkdirSync(vendorSchemasDir, { recursive: true });

for (const file of BROWSER_MODULES) {
  fs.copyFileSync(path.join(repoRoot, "src", file), path.join(vendorDir, file));
}

for (const file of SCHEMA_FILES) {
  fs.copyFileSync(path.join(repoRoot, "schemas", file), path.join(vendorSchemasDir, file));
}

console.log(`Synced ${BROWSER_MODULES.length} browser modules and ${SCHEMA_FILES.length} schemas into site/vendor/trackables/.`);
