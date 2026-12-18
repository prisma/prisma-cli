#!/usr/bin/env node
/**
 * Enumerate every published error code (dotted `NAMESPACE.SUBCODE`, see
 * docs/product/error-conventions.md) defined in production source, for the
 * error registry at docs/reference/error-reference.md and the hosted
 * reference at https://docs.prisma.io/docs/cli/error-reference.
 *
 * Modes:
 *   node scripts/list-error-codes.mjs                       # JSON to stdout
 *   node scripts/list-error-codes.mjs --format markdown     # reference skeleton
 *   node scripts/list-error-codes.mjs --verify <page.md>    # exit 1 + list any
 *                                                           # known code missing
 *                                                           # from the given file
 *   --root <dir>   repo root to scan (default: this script's parent repo);
 *                  lets the docs-site repo run it against a prisma-cli checkout.
 *
 * Codes are string literals whose namespace is on the closed list below.
 * Scanned: git-tracked .ts files under each package's src tree (production
 * source only — tests assert codes, they don't define them).
 *
 * `codesInBuiltText` reads the same codes from published JavaScript, for
 * the compatibility check (`pnpm check:compat`), which compares the codes
 * of the last release with those of the build.
 */

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { argv, exit, stderr, stdout } from "node:process";
import { fileURLToPath } from "node:url";

export const NAMESPACES = [
  "ADDRESS",
  "AUTH",
  "BRANCH",
  "BUCKET",
  "BUILD",
  "CLI",
  "DEPLOY",
  "FEEDBACK",
  "GIT",
  "INIT",
  "POSTGRES",
  "PROJECT",
  "SERVICE",
  "SKILLS",
  "STUDIO",
  "VARIABLE",
];

const CODE = `(?:${NAMESPACES.join("|")})\\.[A-Z][A-Z0-9_]*`;
const CODE_RE = new RegExp(`["'](${CODE})["']`, "g");
const BUILT_CODE_RE = new RegExp(`(["'\`])(${CODE})\\1`, "g");

export function codesInBuiltText(text) {
  return [...text.matchAll(BUILT_CODE_RE)].map((match) => match[2]);
}

const TEST_FILE_RE = /\.(test|test-d)\.ts$/;

export function extractCodes(root) {
  const files = execFileSync("git", ["ls-files", "packages/**/*.ts"], {
    cwd: root,
    encoding: "utf-8",
  })
    .split("\n")
    .filter(
      (f) =>
        f.includes("/src/") && !TEST_FILE_RE.test(f) && !f.includes("/test/"),
    )
    // `git ls-files` lists what the index tracks, which includes a file
    // deleted in the working tree but not yet staged. Reading one throws,
    // so a branch mid-delete would crash the check instead of running it.
    .filter((f) => existsSync(join(root, f)));

  const codes = new Map();
  for (const file of files) {
    const text = readFileSync(join(root, file), "utf-8");
    for (const match of text.matchAll(CODE_RE)) {
      const code = match[1];
      if (!codes.has(code)) codes.set(code, new Set());
      codes.get(code).add(file);
    }
  }
  return [...codes.entries()]
    .map(([code, fileSet]) => ({
      code,
      namespace: code.split(".")[0],
      files: [...fileSet].sort(),
    }))
    .sort((a, b) => a.code.localeCompare(b.code));
}

export function toMarkdown(entries) {
  const lines = ["# Error reference", ""];
  let current = "";
  for (const entry of entries) {
    if (entry.namespace !== current) {
      current = entry.namespace;
      lines.push(`## ${current}`, "");
    }
    lines.push(`### ${entry.code}`, "");
  }
  return lines.join("\n");
}

export function verify(entries, pageText) {
  return entries.filter((e) => !pageText.includes(e.code)).map((e) => e.code);
}

function main() {
  const args = argv.slice(2);
  const readFlag = (name) => {
    const i = args.indexOf(name);
    return i === -1 ? undefined : args[i + 1];
  };

  const root =
    readFlag("--root") ??
    join(fileURLToPath(new URL(".", import.meta.url)), "..");
  const entries = extractCodes(root);

  const verifyPath = readFlag("--verify");
  if (verifyPath !== undefined) {
    const missing = verify(entries, readFileSync(verifyPath, "utf-8"));
    if (missing.length > 0) {
      stderr.write(
        `error-reference is missing ${missing.length} of ${entries.length} known codes:\n`,
      );
      for (const code of missing) stderr.write(`  ${code}\n`);
      exit(1);
    }
    stdout.write(`error-reference lists all ${entries.length} known codes.\n`);
    return;
  }

  const format = readFlag("--format") ?? "json";
  stdout.write(
    format === "markdown"
      ? `${toMarkdown(entries)}\n`
      : `${JSON.stringify(entries, null, 2)}\n`,
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
