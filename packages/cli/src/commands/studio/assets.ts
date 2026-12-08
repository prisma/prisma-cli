import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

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

/**
 * The first candidate holding the whole bundle. A missing bundle is a
 * broken build or install, not something a user can fix, so it throws.
 */
export function findAssetDirectory(candidates: readonly string[]): string {
  const found = candidates.find((dir) =>
    ASSET_FILES.every((file) => existsSync(join(dir, file))),
  );
  if (found === undefined) {
    throw new Error(
      `Prisma Studio's browser bundle (${ASSET_FILES.join(", ")}) is missing; looked in: ${candidates.join(", ")}. Build @prisma/cli to create it.`,
    );
  }
  return found;
}
