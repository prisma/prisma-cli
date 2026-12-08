#!/usr/bin/env node
/**
 * Builds the browser assets `prisma studio` serves: studio-client/entry.tsx
 * bundled with React and @prisma/studio-core's UI into
 * dist/studio/studio.js and dist/studio/studio.css.
 *
 * Runs after tsdown in this package's build (tsdown cleans dist first).
 * packages/prisma runs it too, with its own dist/studio as the output
 * directory argument, so both published bins find the assets next to
 * their entry file and neither package's build depends on the other's.
 *
 * Usage: node build-studio-assets.mjs [outdir]   (default: dist/studio)
 *
 * Studio is Apache-2.0 and asks redistributors to carry its NOTICE and
 * license, so both are copied in beside the bundle.
 */
import { copyFile, mkdir, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const packageDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const outdir = resolve(process.argv[2] ?? join(packageDir, "dist", "studio"));

await rm(outdir, { recursive: true, force: true });
await mkdir(outdir, { recursive: true });

await build({
  absWorkingDir: packageDir,
  entryPoints: { studio: "studio-client/entry.tsx" },
  outdir,
  bundle: true,
  format: "esm",
  platform: "browser",
  target: ["es2022"],
  jsx: "automatic",
  minify: true,
  legalComments: "linked",
  define: { "process.env.NODE_ENV": '"production"' },
  loader: {
    ".svg": "dataurl",
    ".png": "dataurl",
    ".woff": "dataurl",
    ".woff2": "dataurl",
  },
  logLevel: "warning",
});

// The package's exports map hides package.json, so resolve the directory
// through the dependency link pnpm puts in this package's node_modules.
const studioCoreDir = join(
  packageDir,
  "node_modules",
  "@prisma",
  "studio-core",
);
await copyFile(join(studioCoreDir, "NOTICE"), join(outdir, "NOTICE"));
await copyFile(join(studioCoreDir, "LICENSE"), join(outdir, "LICENSE"));
