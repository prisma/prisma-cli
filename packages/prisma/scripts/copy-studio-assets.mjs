#!/usr/bin/env node
/**
 * Copies `prisma studio`'s browser assets from @prisma/cli's build into
 * this package's dist. This package bundles @prisma/cli's source into
 * dist/prisma.js, and the studio command looks for its assets in a
 * `studio` directory beside the bundle it runs from.
 */
import { cp, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const packageDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = join(packageDir, "..", "cli", "dist", "studio");
const target = join(packageDir, "dist", "studio");

const built = await stat(join(source, "studio.js")).catch(() => undefined);
if (built === undefined) {
  console.error(
    `Studio assets not found at ${source}. Build @prisma/cli first (pnpm build runs both in order).`,
  );
  process.exit(1);
}

await rm(target, { recursive: true, force: true });
await cp(source, target, { recursive: true });
