/**
 * The `prisma/config` subpath: what a user's prisma.config.ts imports.
 * Re-exported from the engine so user repos never depend on
 * @prisma/cli-engine directly.
 */
import { definePrismaConfig as defineConfig } from "@prisma/cli-engine";
import type { ServiceConfig } from "@prisma/compute-sdk/service/settings";

/**
 * The `service` section: the Service config. `prisma deploy` reads it in a
 * repository with no `composer` section. Every field is optional and
 * replaces what the repository's own files would give.
 */
export type { ServiceConfig };

/**
 * The engine's function, with the `service` section typed. The other
 * sections are typed by the helper their own package exports.
 */
export const definePrismaConfig: <
  T extends Record<string, unknown> & { readonly service?: ServiceConfig },
>(
  config: T,
) => T & { readonly $prismaConfig: number } = defineConfig;
