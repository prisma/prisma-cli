import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { codesInBuiltText } from "../../../scripts/error-code-patterns.mjs";
import { CheckCannotRun } from "./compat-check-core";

const JAVASCRIPT_FILE = /\.[cm]?js$/;

/**
 * The error codes in the published JavaScript of an installed `prisma`
 * and of the `@prisma/cli-engine` that copy resolves, so a release is
 * read with its own engine.
 */
export function errorCodesOfPackage(packageDir: string): Set<string> {
  const engineDir = dirname(
    createRequire(join(packageDir, "package.json")).resolve(
      "@prisma/cli-engine/package.json",
    ),
  );
  const codes = new Set<string>();
  for (const dir of [packageDir, engineDir]) {
    const dist = join(dir, "dist");
    if (!existsSync(dist)) {
      throw new CheckCannotRun(`${dist} does not exist`);
    }
    for (const code of codesInJavaScript(dist)) codes.add(code);
  }
  return codes;
}

function* codesInJavaScript(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "node_modules") yield* codesInJavaScript(path);
    } else if (JAVASCRIPT_FILE.test(entry.name)) {
      yield* codesInBuiltText(readFileSync(path, "utf8"));
    }
  }
}
