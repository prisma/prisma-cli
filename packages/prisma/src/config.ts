/**
 * The `prisma/config` subpath: what a user's prisma.config.ts imports.
 * Re-exported from the engine so user repos never depend on
 * @prisma/cli-engine directly.
 */
import { definePrismaConfig as defineConfig } from "@prisma/cli-engine";
import type { AppConfig } from "@prisma/compute-sdk/app";

/**
 * The `app` section: the App config of a single-app deploy. Every field
 * is optional and replaces the Build setting that `prisma deploy` would
 * take from the repository's own files.
 */
export type { AppConfig };

/**
 * The engine's function, with the `app` section typed. The other
 * sections are typed by the helper their own package exports.
 */
export const definePrismaConfig: <
  T extends Record<string, unknown> & { readonly app?: AppConfig },
>(
  config: T,
) => T & { readonly $prismaConfig: number } = defineConfig;
