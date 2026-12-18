import { defineSessionCommand, flag } from "@prisma/cli-engine";
import {
  type CliStructuredError,
  notOk,
  ok,
} from "@prisma/cli-engine/protocol";
import { Result } from "better-result";
import { outputSchemaFor } from "../../result-schemas";
import { assetDirectoryCandidates, findAssetDirectory } from "./assets";
import { configuredConnection } from "./config";
import { resolveConnection, type StudioConnection } from "./connection";
import { invalidPortError } from "./errors";

/** Studio's `--json` result. It reports nothing: Studio runs until it is
 *  stopped, and a stop ends it with `{}`. */
// biome-ignore lint/suspicious/noEmptyInterface: Record<string, never> would generate a `not` keyword the compatibility check cannot compare
export interface StudioJson {}

/** Studio's traditional port, used when free and --port is left out. */
export const DEFAULT_STUDIO_PORT = 5555;

export const studioCommand = defineSessionCommand({
  help: {
    summary:
      "Browse and edit a database's data in your browser, served from this machine",
    description:
      "Starts Prisma Studio, a visual editor for your database's tables: browse and filter rows, edit, add and delete them, follow relations, and run SQL. It serves Studio from a local web server on this machine, at http://localhost:5555 unless that port is taken, and opens it in your browser. It runs until you stop it with Ctrl-C. Studio connects straight to the database: --db names it, and without --db it uses db.connection from the orm section of prisma.config.ts, the database the db commands use. It opens PostgreSQL (postgres://), MySQL (mysql://) and SQLite (file:) databases. Prisma Postgres is PostgreSQL: `postgres connection create` gives a Prisma Postgres database's connection string. A relative SQLite path is relative to the working directory for --db, and to the config file for db.connection. Edits are written to the database as you make them. The server answers only this machine, and only Studio's own page.",
    examples: [
      "studio",
      'studio --db "$DATABASE_URL"',
      "studio --port 4000 --no-browser",
    ],
  },
  outputSchema: outputSchemaFor("studio"),
  args: {
    flags: {
      db: flag.string({
        brief:
          "Connection string of the database to open: postgres://, mysql:// or file: (default: db.connection in prisma.config.ts)",
        placeholder: "url",
      }),
      port: flag.number({
        brief:
          "Port for Studio's local web server (default: 5555, or any free port when 5555 is taken)",
        placeholder: "port",
      }),
      browser: flag.optionalBoolean({
        brief:
          "Open Studio in your browser once it is running; --no-browser only prints its URL (default: open it when the terminal is interactive)",
      }),
    },
  },
  handler: async (args, ctx) => {
    const port = args.flags.port;
    if (
      port !== undefined &&
      (!Number.isInteger(port) || port < 1 || port > 65535)
    ) {
      return notOk(invalidPortError(port));
    }

    const connection = await studioConnection(
      args.flags.db,
      ctx.cwd,
      ctx.configPath,
    );
    if (connection.isErr()) {
      return notOk(connection.error);
    }

    // The drivers and @prisma/studio-core (whose build imports React)
    // load only here, so no other command pays for them at startup.
    const [{ openDatabase }, { startStudioServer }] = await Promise.all([
      import("./database"),
      import("./server"),
    ]);

    ctx.report({
      kind: "step-started",
      step: "Connecting to the database",
      data: { connection: connection.value.redacted },
    });
    const database = await openDatabase(connection.value);
    if (database.isErr()) {
      ctx.report({
        kind: "step-finished",
        step: "Connecting to the database",
        outcome: "failed",
      });
      return notOk(database.error);
    }
    ctx.report({
      kind: "step-finished",
      step: "Connecting to the database",
      outcome: "ok",
    });

    // Ctrl-C while connecting: stop before serving or opening anything.
    if (ctx.signal.aborted) {
      await database.value.close().catch(() => {});
      return ok(undefined);
    }

    let assetDir: string;
    try {
      assetDir = findAssetDirectory(assetDirectoryCandidates(import.meta.url));
    } catch (error) {
      await database.value.close().catch(() => {});
      throw error;
    }
    const server = await startStudioServer({
      executor: database.value.executor,
      provider: connection.value.provider,
      assetDir,
      port,
      preferredPort: DEFAULT_STUDIO_PORT,
    });
    if (server.isErr()) {
      await database.value.close().catch(() => {});
      return notOk(server.error);
    }

    try {
      if (ctx.signal.aborted) {
        return ok(undefined);
      }
      if (args.flags.browser === false) {
        ctx.report({
          kind: "endpoint",
          name: "Prisma Studio",
          url: server.value.url,
        });
      } else {
        await ctx.openUrl({ url: server.value.url, message: "Prisma Studio" });
      }
      ctx.report({
        kind: "message",
        severity: "info",
        text: "Studio is running. Press Ctrl-C to stop it.",
      });
      await untilAborted(ctx.signal);
    } finally {
      await server.value.close();
      await database.value.close().catch(() => {});
    }
    return ok(undefined);
  },
});

/** `--db`, or else `orm.db.connection` from prisma.config.ts. */
async function studioConnection(
  flagValue: string | undefined,
  cwd: string,
  configPath: string | undefined,
): Promise<Result<StudioConnection, CliStructuredError>> {
  if (flagValue !== undefined) {
    return resolveConnection(flagValue, cwd);
  }
  const configured = await configuredConnection(cwd, configPath);
  return configured.isErr()
    ? Result.err(configured.error)
    : resolveConnection(configured.value.value, configured.value.baseDir);
}

function untilAborted(signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    signal.addEventListener("abort", () => resolve(), { once: true });
  });
}
