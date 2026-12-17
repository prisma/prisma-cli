/** The `postgres backup list` command. */

import {
  type Block,
  defineCommand,
  flag,
  type Presentations,
} from "@prisma/cli-engine";
import { ok } from "@prisma/cli-engine/protocol";
import { Result } from "better-result";
import { parseBackupLimit } from "../../controllers/database";
import { serializeDatabaseBackupList } from "../../presenters/database";
import { outputSchemaFor } from "../../result-schemas";
import type { DatabaseBackupListResult } from "../../types/database";
import {
  branchFlag,
  databasePositional,
  projectFlag,
  resolvePostgresDatabase,
} from "./context";
import { backupRows, backupStdoutRows } from "./presentation";

const TITLE = "Listing platform-created database backups.";

const PITR_DOCS_URL =
  "https://www.prisma.io/docs/postgres/database/point-in-time-recovery";

/** The point-in-time recovery row: the window, or why there is none. */
function pitrValue(pitr: DatabaseBackupListResult["pitr"]): string | null {
  if (pitr.readFailed) return "unknown; the window could not be read";
  if (pitr.availableOnPlan === null) return null;
  if (!pitr.availableOnPlan) return "not included in this plan";
  return pitr.window
    ? `${pitr.window.oldest} to ${pitr.window.newest}`
    : "not yet available; if this database supports it, the window opens once the first backup completes";
}

/** How to use point-in-time recovery, said wherever the plan includes it,
 *  so a reader who finds no backups is not left thinking nothing can be
 *  restored. */
function pitrLead(result: DatabaseBackupListResult): string[] {
  if (result.pitr.window === null) {
    return [
      'If this database supports point-in-time recovery, its window opens once the first backup completes. Some older databases do not; the database\'s "Point in time" page in the Console says which applies.',
    ];
  }
  if (result.backups.length === 0) {
    return [
      "No daily backups does not mean nothing can be restored: point-in-time recovery restores this database's data as of any time in the window above.",
    ];
  }
  return [];
}

function pitrGuidance(result: DatabaseBackupListResult): string[] {
  if (result.pitr.availableOnPlan !== true) return [];
  return [
    ...pitrLead(result),
    'A point-in-time restore creates a new database and leaves this one unchanged. Start it from the database\'s "Point in time" page in the Console, with the MCP tool create_prisma_postgres_recovery, or with the Management API: POST /v1/projects/{projectId}/databases with a source of type "pitr", the databaseId and a targetTime inside the window.',
    `Point-in-time recovery: ${PITR_DOCS_URL}`,
  ];
}

function backupListPresentations(
  result: DatabaseBackupListResult,
): Presentations {
  const rows = backupRows(result.backups);
  const stdoutRows = backupStdoutRows(result.backups);
  const pitr = pitrValue(result.pitr);
  const guidance = pitrGuidance(result);
  return {
    next: () => [],
    human: (): Block[] => [
      { kind: "summary", status: "info", text: TITLE },
      {
        kind: "fields",
        rows: [
          { label: "database", value: result.database.name },
          ...(result.retentionDays !== null
            ? [{ label: "retention", value: `${result.retentionDays} days` }]
            : []),
          ...(pitr !== null
            ? [{ label: "point-in-time recovery", value: pitr }]
            : []),
        ],
      },
      ...(rows.length === 0
        ? [
            {
              kind: "summary" as const,
              status: "info" as const,
              text: "No backups found.",
            },
          ]
        : [
            {
              kind: "table" as const,
              columns: ["Id", "Type", "Status", "Size", "Created"],
              rows,
            },
          ]),
      ...(result.hasMore
        ? [
            {
              kind: "list" as const,
              items: ["More backups exist; raise --limit to see them."],
            },
          ]
        : []),
      ...(guidance.length > 0
        ? [{ kind: "list" as const, items: guidance }]
        : []),
    ],
    stdout: () => stdoutRows,
    json: () => serializeDatabaseBackupList(result),
  };
}

export const postgresBackupListCommand = defineCommand({
  outputSchema: outputSchemaFor("postgres backup list"),
  args: {
    positionals: { database: databasePositional },
    flags: {
      limit: flag.string({
        brief: "Maximum number of backups to return",
        placeholder: "n",
      }),
      project: projectFlag,
      branch: branchFlag,
    },
  },
  help: {
    summary:
      "List a database's backups and the times its data can be restored to",
    description:
      "Daily backups are created automatically by the platform on plans that keep them; restore one in place with 'postgres backup restore' and a listed backup id. The output also shows the point-in-time recovery window: the oldest and newest times this database's data can be restored to, the newest about 10 minutes ago. A point-in-time restore creates a new database from the Console or the Management API; for a database that supports it, the window opens once the first backup completes; some older databases do not.",
    examples: [
      "postgres backup list db_123",
      "postgres backup list acme-production --limit 50",
    ],
  },
  needs: { credentials: true },
  handler: async (args, ctx) => {
    const limit = parseBackupLimit(args.flags.limit);
    const { provider, projectId, projectName, database } =
      await resolvePostgresDatabase(
        ctx,
        args.flags,
        args.positionals.database,
        "postgres backup list",
      );
    const backups = await provider.listBackups(database.id, {
      limit,
      signal: ctx.signal,
    });
    // The daily backups are listed even when the point-in-time recovery
    // window cannot be read; the window is then reported as unknown.
    const read = await Result.tryPromise(() =>
      provider.getPitrWindow(database.id, { signal: ctx.signal }),
    );
    if (read.isErr() && ctx.signal?.aborted) throw read.error.cause;
    const pitr: DatabaseBackupListResult["pitr"] = read.isOk()
      ? { ...read.value, readFailed: false }
      : { availableOnPlan: null, window: null, readFailed: true };

    const result: DatabaseBackupListResult = {
      projectId,
      projectName,
      database,
      backups: backups.backups,
      retentionDays: backups.retentionDays,
      hasMore: backups.hasMore,
      pitr,
    };
    return ok(ctx.present({ data: result }, backupListPresentations(result)));
  },
});
