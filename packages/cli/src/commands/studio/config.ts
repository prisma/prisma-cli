import { loadConfig } from "@prisma/cli-engine";
import type { Diagnostic } from "@prisma/cli-engine/protocol";
import { CliStructuredError } from "@prisma/cli-engine/protocol";
import { Result } from "better-result";
import { getCliVersion } from "../../lib/version";

/**
 * `db.connection` from the `orm` section of prisma.config.ts, nearest
 * file on the config chain first, or undefined when no file sets it.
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
): Promise<Result<unknown, CliStructuredError>> {
  const loaded = await loadConfig(cwd, configPath, getCliVersion());
  const fileLevel = loaded.diagnostics.find((entry) => entry.section === null);
  if (fileLevel !== undefined) {
    return Result.err(structuredError(fileLevel.diagnostic));
  }
  for (const file of loaded.files) {
    const connection = dbConnection(file.sections.orm);
    if (connection !== undefined) {
      return Result.ok(connection);
    }
  }
  return Result.ok(undefined);
}

function dbConnection(orm: unknown): unknown {
  if (typeof orm !== "object" || orm === null) {
    return undefined;
  }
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
