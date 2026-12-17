/**
 * `prisma studio` on a real Prisma Postgres database: create one in a
 * scratch project, mint a connection string, open Studio on it with the
 * shipped binary, and drive Studio's /bff endpoint the way its page
 * does — read, write through a transaction, read the write back.
 *
 * Studio itself calls no management API; the real API is what makes the
 * database. The point is that a Prisma Postgres connection string is an
 * ordinary PostgreSQL one to Studio.
 *
 * The connection string is a live credential: nothing here prints it,
 * and a failed assertion compares only values derived from query
 * results.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { afterAll, beforeAll, expect, it } from "vitest";

import { CLI_BINARY, scratchDatabaseName, scratchName } from "./harness";
import { useScratchProject } from "./scratch";
import { describeCommand } from "./suite";

const scratch = useScratchProject("studio");

let databaseId: string | undefined;
let connectionString: string | undefined;

interface StudioRun {
  readonly child: ChildProcess;
  readonly url: string;
  readonly events: unknown[];
  readonly exited: Promise<number | null>;
}

/** Starts the shipped binary and resolves once it announces its URL. */
function startStudio(connection: string): Promise<StudioRun> {
  const child = spawn(
    process.execPath,
    [CLI_BINARY, "studio", "--db", connection, "--no-browser", "--json"],
    {
      // Studio needs no credential, so the child gets none.
      env: {
        PATH: process.env.PATH,
        HOME: process.env.TMPDIR ?? "/tmp",
        TMPDIR: process.env.TMPDIR,
        DO_NOT_TRACK: "1",
        PRISMA_NEXT_DISABLE_TELEMETRY: "1",
        CI: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const events: unknown[] = [];
  // "close", not "exit": it fires once stdout has closed, so every line,
  // the final result frame included, has reached the reader below.
  const exited = new Promise<number | null>((resolve) =>
    child.once("close", (code) => resolve(code)),
  );
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("studio did not announce its URL within 60s"));
    }, 60_000);
    child.once("exit", () => {
      clearTimeout(timer);
      // A no-op once the URL resolved the promise.
      reject(
        new Error(
          `studio exited before announcing its URL: ${JSON.stringify(events.at(-1) ?? null).slice(0, 500)}`,
        ),
      );
    });
    const stdout = child.stdout;
    if (stdout === null) {
      reject(new Error("studio's stdout is not piped"));
      return;
    }
    createInterface({ input: stdout }).on("line", (line) => {
      const event = JSON.parse(line) as { kind?: string; url?: string };
      events.push(event);
      if (event.kind === "endpoint" && typeof event.url === "string") {
        clearTimeout(timer);
        resolve({ child, url: event.url, events, exited });
      }
    });
  });
}

async function bff(url: string, body: unknown): Promise<unknown> {
  const response = await fetch(`${url}/bff`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  expect(response.status).toBe(200);
  return response.json();
}

describeCommand("studio", () => {
  beforeAll(async () => {
    const created = await scratch.run([
      "postgres",
      "create",
      scratchDatabaseName("studio"),
    ]);
    databaseId = (
      created.envelope.result as { readonly database: { readonly id: string } }
    ).database.id;

    const connection = await scratch.run([
      "postgres",
      "connection",
      "create",
      databaseId,
      "--name",
      scratchName("studio"),
    ]);
    connectionString = (
      connection.envelope.result as { readonly connectionString: string }
    ).connectionString;
  });

  afterAll(async () => {
    if (databaseId === undefined) return;
    await scratch.run(
      ["postgres", "delete", databaseId, "--confirm", databaseId],
      {
        expectOk: false,
      },
    );
  });

  it("opens Studio on a Prisma Postgres database and runs its queries", async () => {
    if (connectionString === undefined) {
      throw new Error("postgres connection create did not run");
    }
    const studio = await startStudio(connectionString);
    try {
      expect(new URL(studio.url).hostname).toBe("localhost");

      const page = await fetch(`${studio.url}/`);
      expect(page.status).toBe(200);
      const bundle = await fetch(`${studio.url}/studio.js`);
      expect(bundle.status).toBe(200);

      const ping = await bff(studio.url, {
        procedure: "query",
        query: { sql: "select 1 as one", parameters: [] },
      });
      expect(ping).toEqual([null, [{ one: 1 }]]);

      const written = await bff(studio.url, {
        procedure: "transaction",
        queries: [
          {
            sql: "create table studio_e2e (id int primary key, note text)",
            parameters: [],
          },
          {
            sql: "insert into studio_e2e (id, note) values ($1, $2)",
            parameters: [1, "written through studio"],
          },
        ],
      });
      expect((written as unknown[])[0]).toBeNull();

      const read = await bff(studio.url, {
        procedure: "query",
        query: { sql: "select id, note from studio_e2e", parameters: [] },
      });
      expect(read).toEqual([null, [{ id: 1, note: "written through studio" }]]);
    } finally {
      studio.child.kill("SIGINT");
    }

    // Ctrl-C ends a session at 130, and the envelope reports success.
    expect(await studio.exited).toBe(130);
    const result = studio.events.at(-1) as {
      readonly kind: string;
      readonly envelope: { readonly ok: boolean };
    };
    expect(result.kind).toBe("result");
    expect(result.envelope.ok).toBe(true);
  });
});
