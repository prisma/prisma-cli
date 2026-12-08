import { dirname } from "node:path";
import { loadConfig, resolveSectionOverChain } from "@prisma/cli-engine";
import type { Diagnostic } from "@prisma/cli-engine/protocol";
import { CliStructuredError } from "@prisma/cli-engine/protocol";
import { ormConfigSection } from "@prisma/orm-toolchain/cli";
import { Result } from "better-result";
import { getCliVersion } from "../../lib/version";

export interface ConfiguredConnection {
  /** `orm.db.connection` as the merged config chain resolves it. */
  readonly value: unknown;
  /** The directory of the config file that declared `orm.db`, which a
   *  relative SQLite path is relative to. */
  readonly baseDir: string;
}

/**
 * `db.connection` from the `orm` section of prisma.config.ts, merged
 * over the config chain the way the engine merges it for every command,
 * so a nearer file's `db` replaces a parent's.
 *
 * Studio reads only this one field, so it loads the config itself rather
 * than declaring the `orm` section as a need: the engine would then
 * validate the whole section, and `studio --db <url>` must work in a
 * directory with no ORM setup at all. Only `studio` without `--db` calls
 * this.
 */
export async function configuredConnection(
  cwd: string,
  configPath: string | undefined,
): Promise<Result<ConfiguredConnection, CliStructuredError>> {
  const loaded = await loadConfig(cwd, configPath, getCliVersion());
  const fileLevel = loaded.diagnostics.find((entry) => entry.section === null);
  if (fileLevel !== undefined) {
    return Result.err(structuredError(fileLevel.diagnostic));
  }
  const orm = resolveSectionOverChain(ormConfigSection, loaded.files);
  const declaredIn = orm.ok ? orm.provenance.keys.db : undefined;
  if (!orm.ok || declaredIn === undefined) {
    // An unreadable orm section is the ORM's to report; to Studio it
    // names no database.
    return Result.ok({ value: undefined, baseDir: cwd });
  }
  return Result.ok({
    value: dbConnection(orm.value),
    baseDir: dirname(declaredIn),
  });
}

function dbConnection(orm: unknown): unknown {
  const db = (orm as { db?: unknown }).db;
  if (typeof db !== "object" || db === null) {
    return undefined;
  }
  return (db as { connection?: unknown }).connection;
}

/* The engine raises the same failure for a command that declares a
 * config need, but exports no builder for it (see skills/config.ts). */
function structuredError(diagnostic: Diagnostic): CliStructuredError {
  return new CliStructuredError(diagnostic.code, diagnostic.summary, {
    severity: diagnostic.severity,
    why: diagnostic.why,
    nextActions: diagnostic.nextActions,
    where: diagnostic.where,
    meta: diagnostic.meta,
    docsUrl: diagnostic.docsUrl,
  });
}
