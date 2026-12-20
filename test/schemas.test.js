import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

test("published JSON schemas parse cleanly and enforce strict Draft 2020-12 contracts", () => {
  const configSchemaPath = path.join(repoRoot, "schemas", "trackables-config-v2.schema.json");
  const eventSchemaPath = path.join(repoRoot, "schemas", "trackables-event-v2.schema.json");

  const configSchema = JSON.parse(fs.readFileSync(configSchemaPath, "utf8"));
  const eventSchema = JSON.parse(fs.readFileSync(eventSchemaPath, "utf8"));

  assert.equal(configSchema.$schema, "https://json-schema.org/draft/2020-12/schema");
  assert.equal(configSchema.additionalProperties, false);
  assert.equal(configSchema.properties.schemaVersion.const, 2);
  assert.equal(configSchema.properties.identity.properties.storageKey.default, "trackables.visitId");
  assert.equal(configSchema.$defs.trackable.additionalProperties, false);

  assert.equal(eventSchema.$schema, "https://json-schema.org/draft/2020-12/schema");
  assert.equal(eventSchema.additionalProperties, false);
  assert.equal(eventSchema.properties.payload.maxProperties, 8);
  assert.equal(eventSchema.properties.payload.additionalProperties.oneOf[0].maxLength, 512);
});

test("Layer 1 codebase, schemas, CLI, package metadata, examples, site, public docs, and README contain zero OSIS references", () => {
  const dirsToCheck = ["src", "bin", "schemas", "examples", "site", "scripts"];
  const filesToCheck = ["package.json", "README.md", "docs/lab-manual.md"];
  const offenders = [];

  function scanDir(absDir) {
    for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
      const fullPath = path.join(absDir, entry.name);
      if (entry.isDirectory()) {
        scanDir(fullPath);
      } else if (entry.isFile()) {
        const content = fs.readFileSync(fullPath, "utf8");
        if (/\bosis\b/i.test(content)) {
          offenders.push(path.relative(repoRoot, fullPath));
        }
      }
    }
  }

  for (const dir of dirsToCheck) {
    scanDir(path.join(repoRoot, dir));
  }
  for (const file of filesToCheck) {
    const fullPath = path.join(repoRoot, file);
    const content = fs.readFileSync(fullPath, "utf8");
    if (/\bosis\b/i.test(content)) {
      offenders.push(file);
    }
  }

  assert.deepEqual(offenders, [], `Found forbidden OSIS reference in Layer 1 files: ${offenders.join(", ")}`);
});

test("site/vendor/trackables stays byte-identical to src/ and schemas/", () => {
  const browserFiles = ["index.js", "trackables.js", "validator.js", "sanitizers.js", "transports.js"];
  for (const file of browserFiles) {
    const srcContent = fs.readFileSync(path.join(repoRoot, "src", file), "utf8");
    const vendorContent = fs.readFileSync(path.join(repoRoot, "site", "vendor", "trackables", file), "utf8");
    assert.equal(vendorContent, srcContent, `site/vendor/trackables/${file} is out of sync with src/${file}`);
  }

  const schemaFiles = ["trackables-config-v2.schema.json", "trackables-event-v2.schema.json"];
  for (const file of schemaFiles) {
    const srcContent = fs.readFileSync(path.join(repoRoot, "schemas", file), "utf8");
    const vendorContent = fs.readFileSync(
      path.join(repoRoot, "site", "vendor", "trackables", "schemas", file),
      "utf8"
    );
    assert.equal(vendorContent, srcContent, `site/vendor/trackables/schemas/${file} is out of sync`);
  }
});
