import { defineConfig } from "tsdown";

export default defineConfig([
  // The shipped CLI. Bundled (not unbundle) so the private
  // @repo/cli-telemetry workspace package lands inside this package's
  // own dist instead of being a published dependency; the sender entry
  // ships the forkable script at dist/sender.js. credentials-store is
  // bundled because its xdg-app-paths dependency publishes a broken Deno
  // conditional export. @prisma/studio-core is bundled for the few
  // server-side pieces `studio` uses (the postgres.js executor and the
  // BFF error serializer), so the published package does not depend on
  // Studio's React UI; that UI ships prebuilt in dist/studio instead
  // (scripts/build-studio-assets.mjs). Other published deps stay external.
  {
    entry: {
      cli: "src/bin.ts",
      sender: "src/commands/telemetry/sender.ts",
    },
    format: ["esm"],
    clean: true,
    shims: true,
    fixedExtension: false,
    deps: {
      alwaysBundle: [
        "@prisma/credentials-store",
        "@prisma/studio-core",
        "@repo/cli-telemetry",
      ],
    },
    define: { __PRISMA_SCHEMA_PACKAGE__: JSON.stringify("@prisma/cli") },
    outDir: "dist",
  },
]);
