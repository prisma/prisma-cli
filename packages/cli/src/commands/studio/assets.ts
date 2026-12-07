import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { CliStructuredError } from "@prisma/cli-engine/protocol";
import { Result } from "better-result";
import { assetsMissingError } from "./errors";

/** The browser bundle scripts/build-studio-assets.mjs writes. */
export const ASSET_FILES = ["studio.js", "studio.css"] as const;
export type AssetFile = (typeof ASSET_FILES)[number];

/**
 * Where the browser bundle lives: dist/studio beside the bundled bin
 * (both published packages), or the CLI package's dist when this file
 * runs from source in a checkout.
 */
export function assetDirectoryCandidates(moduleUrl: string): string[] {
  const here = dirname(fileURLToPath(moduleUrl));
  return [join(here, "studio"), join(here, "..", "..", "..", "dist", "studio")];
}

export function findAssetDirectory(
  candidates: readonly string[],
): Result<string, CliStructuredError> {
  const found = candidates.find((dir) =>
    ASSET_FILES.every((file) => existsSync(join(dir, file))),
  );
  return found === undefined
    ? Result.err(assetsMissingError(candidates))
    : Result.ok(found);
}
