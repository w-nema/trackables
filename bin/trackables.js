#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { lintConfigFile } from "../src/linter.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgPath = path.resolve(__dirname, "..", "package.json");
const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));

function printHelp() {
  console.log(`trackables v${pkg.version} — Privacy-first declarative DOM capture linter

Usage:
  trackables check --config <path> [--site-root <dir>] [--forbid-unbounded-cbs] [--require-code-sanitizers] [--json]
  trackables check <config-path> [--site-root <dir>] [--forbid-unbounded-cbs] [--require-code-sanitizers] [--json]
  trackables validate <config-path> [--forbid-unbounded-cbs] [--require-code-sanitizers] [--json]

Options:
  -c, --config <path>          Path to trackables-config v2 JSON file
  -s, --site-root <dir>        Directory of built HTML files to check surfaces and selectors against
      --forbid-unbounded-cbs   Reject cbs: -1 in strict validation mode
      --require-code-sanitizers Require declared sanitizers on all trigger: "code" dataFields
      --json                   Output machine-readable JSON report
  -v, --version                Show CLI version
  -h, --help                   Show this help message
`);
}

function parseArgs(argv) {
  const args = argv.slice(2);
  if (args.length === 0) {
    return { command: "help" };
  }

  const first = args[0];
  if (first === "-h" || first === "--help" || first === "help") {
    return { command: "help" };
  }
  if (first === "-v" || first === "--version" || first === "version") {
    return { command: "version" };
  }

  const command = first;
  if (command !== "check" && command !== "validate") {
    return { error: `Unknown command "${command}". Run "trackables --help" for usage.` };
  }

  let configPath = null;
  let siteRoot = null;
  let json = false;
  let forbidUnboundedCbs = false;
  let requireCodeSanitizers = false;

  for (let i = 1; i < args.length; i++) {
    const arg = args[i];
    if (arg === "-c" || arg === "--config") {
      configPath = args[++i] ?? null;
      if (!configPath) return { error: `Missing value for ${arg}.` };
    } else if (arg === "-s" || arg === "--site-root") {
      siteRoot = args[++i] ?? null;
      if (!siteRoot) return { error: `Missing value for ${arg}.` };
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "--forbid-unbounded-cbs") {
      forbidUnboundedCbs = true;
    } else if (arg === "--require-code-sanitizers") {
      requireCodeSanitizers = true;
    } else if (arg === "-h" || arg === "--help") {
      return { command: "help" };
    } else if (arg.startsWith("-")) {
      return { error: `Unknown option "${arg}".` };
    } else if (!configPath) {
      configPath = arg;
    } else {
      return { error: `Unexpected argument "${arg}".` };
    }
  }

  if (!configPath) {
    return { error: `Missing required config path. Pass --config <path> or a positional path.` };
  }

  return {
    command,
    configPath,
    siteRoot: command === "validate" ? null : siteRoot,
    json,
    forbidUnboundedCbs,
    requireCodeSanitizers
  };
}

function main() {
  const parsed = parseArgs(process.argv);

  if (parsed.command === "help") {
    printHelp();
    process.exit(0);
  }

  if (parsed.command === "version") {
    console.log(pkg.version);
    process.exit(0);
  }

  if (parsed.error) {
    console.error(`Error: ${parsed.error}`);
    process.exit(2);
  }

  let report;
  try {
    report = lintConfigFile({
      configPath: parsed.configPath,
      siteRoot: parsed.siteRoot,
      validationOptions: {
        forbidUnboundedCbs: parsed.forbidUnboundedCbs,
        requireCodeSanitizers: parsed.requireCodeSanitizers
      }
    });
  } catch (err) {
    if (parsed.json) {
      console.log(JSON.stringify({ ok: false, error: err.message }, null, 2));
    } else {
      console.error(`Error: ${err.message}`);
    }
    process.exit(2);
  }

  if (parsed.json) {
    console.log(JSON.stringify(report, null, 2));
    process.exit(report.ok ? 0 : 1);
  }

  if (report.ok) {
    const surfacePart = parsed.siteRoot
      ? ` across ${report.summary.surfacesDiscovered} HTML surface(s)`
      : "";
    console.log(
      `PASS: ${report.summary.trackablesChecked} trackable(s) validated${surfacePart}.`
    );
    process.exit(0);
  }

  console.error(
    `FAIL: ${report.summary.errorCount} error(s) found in ${parsed.configPath}:`
  );
  for (const err of report.errors) {
    console.error(`  [${err.code}] ${err.path}: ${err.message}`);
  }
  process.exit(1);
}

main();
