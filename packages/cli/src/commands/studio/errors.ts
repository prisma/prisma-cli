import { CliStructuredError } from "@prisma/cli-engine/protocol";
import { CLI_NAME } from "../../cli-name";

export function connectionRequiredError(): CliStructuredError {
  return new CliStructuredError(
    "STUDIO.CONNECTION_REQUIRED",
    "No database to open",
    {
      why: "Studio needs a database connection string. Neither --db nor db.connection in the orm section of prisma.config.ts gives one.",
      nextActions: [
        {
          kind: "run-command",
          label: "Open Studio on a database by its connection string",
          command: `${CLI_NAME} studio --db "$DATABASE_URL"`,
        },
        {
          kind: "user-choice",
          label:
            "Or set orm.db.connection in prisma.config.ts, as the db commands read it.",
        },
      ],
    },
  );
}

export function unsupportedDatabaseError(scheme: string): CliStructuredError {
  return new CliStructuredError(
    "STUDIO.UNSUPPORTED_DATABASE",
    "Studio cannot open this database",
    {
      why: `The connection string starts with "${scheme}:". Studio opens PostgreSQL databases, named by a postgres:// or postgresql:// connection string.`,
      nextActions: [
        {
          kind: "user-choice",
          label:
            "Pass a PostgreSQL connection string with --db. For a Prisma Postgres database, create one with `postgres connection create`.",
        },
      ],
      meta: { scheme },
    },
  );
}

export function connectionFailedError(
  redactedConnection: string,
  detail: string,
): CliStructuredError {
  return new CliStructuredError(
    "STUDIO.CONNECTION_FAILED",
    "Could not connect to the database",
    {
      why: detail,
      nextActions: [
        {
          kind: "user-choice",
          label:
            "Check that the database is running and reachable from this machine, and that the connection string's user and password are right.",
        },
      ],
      meta: { connection: redactedConnection },
    },
  );
}

export function invalidPortError(port: number): CliStructuredError {
  return new CliStructuredError("STUDIO.INVALID_PORT", "Invalid port", {
    why: `--port must be a whole number from 1 to 65535; got ${port}.`,
    nextActions: [
      {
        kind: "run-command",
        label: "Open Studio on port 5555",
        command: `${CLI_NAME} studio --port 5555`,
      },
    ],
    meta: { port },
  });
}

export function portInUseError(port: number): CliStructuredError {
  return new CliStructuredError("STUDIO.PORT_IN_USE", "Port already in use", {
    why: `Another program on this machine is listening on port ${port}.`,
    nextActions: [
      {
        kind: "user-choice",
        label:
          "Stop the program using that port, or pass another one with --port. Leave --port out to let Studio pick a free port.",
      },
    ],
    meta: { port },
  });
}

export function serverFailedError(detail: string): CliStructuredError {
  return new CliStructuredError(
    "STUDIO.SERVER_FAILED",
    "Studio's local server could not start",
    {
      why: detail,
      nextActions: [{ kind: "user-choice", label: "Rerun the command." }],
    },
  );
}

export function assetsMissingError(
  searched: readonly string[],
): CliStructuredError {
  return new CliStructuredError(
    "STUDIO.ASSETS_MISSING",
    "Studio's browser files are missing from this install",
    {
      why: `The CLI ships Studio's page as studio.js and studio.css, and found neither in: ${searched.join(", ")}.`,
      nextActions: [
        {
          kind: "user-choice",
          label:
            "Reinstall the prisma package. When running the CLI from a checkout, build it first with `pnpm --filter @prisma/cli build`.",
        },
      ],
      meta: { searched },
    },
  );
}
