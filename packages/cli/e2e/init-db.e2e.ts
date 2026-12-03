/**
 * `prisma init --db` against the real API: init's local steps, then a
 * new Project linked to the directory and a Prisma Postgres database in
 * it, with the connection URL on stdout. The suite's service token is
 * the credential in force, so no browser sign-in runs; that path is
 * covered by the unit tests in tests/init-db.test.ts.
 *
 * Plain `prisma init` needs no credential and keeps its credential-free
 * happy path in e2e/init.e2e.ts, which runs whether or not this suite
 * has a token.
 *
 * The run answers with a live connection string, so nothing here
 * stringifies the envelope.
 */
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, expect, it } from "vitest";

import { isScratchName, scratchDatabaseName } from "./harness";
import { removeScratchProject } from "./scratch";
import { describeCommand, session } from "./suite";

const PROJECT_ID = /^proj_/;
const DATABASE_ID = /^db_/;

let created: { id: string; name: string; cwd: string } | undefined;

afterAll(async () => {
  if (created === undefined) return;
  if (!isScratchName(created.name)) {
    throw new Error(
      `refusing to remove "${created.name}": not an e2e scratch project`,
    );
  }
  await removeScratchProject(await session(), created);
});

describeCommand("init", () => {
  it("creates a linked Project and a database with --db", async () => {
    const cli = await session();
    const cwd = await cli.workdir();
    await writeFile(
      path.join(cwd, "package.json"),
      `${JSON.stringify({ name: "init-db-e2e", version: "0.0.0" }, null, 2)}\n`,
      "utf8",
    );
    // A name Postgres and Project names both accept, still marked as ours.
    const name = scratchDatabaseName("init");

    // If the Project is created but a later step fails, the run throws
    // before the result is read. Take cleanup ownership from the link init
    // wrote, so afterAll still removes the Project.
    let run: Awaited<ReturnType<typeof cli.run>>;
    try {
      run = await cli.run(["init", "--db", "--name", name], { cwd });
    } finally {
      if (created === undefined) {
        const pin = await readFile(
          path.join(cwd, ".prisma", "local.json"),
          "utf8",
        )
          .then((raw) => JSON.parse(raw) as { projectId?: string })
          .catch(() => undefined);
        if (pin?.projectId !== undefined) {
          created = { id: pin.projectId, name, cwd };
        }
      }
    }
    const database = (
      run.envelope.result as {
        readonly database?: {
          readonly signIn: string;
          readonly project: {
            readonly id: string;
            readonly name: string;
            readonly action: string;
          };
          readonly database: {
            readonly projectId: string;
            readonly database: { readonly id: string; readonly name: string };
            readonly connectionString: string;
          };
        };
      }
    ).database;

    expect(database).toBeDefined();
    if (database === undefined) return;
    created = { id: database.project.id, name: database.project.name, cwd };

    expect(database.signIn).toBe("existing");
    expect(database.project.action).toBe("created");
    expect(database.project.id).toMatch(PROJECT_ID);
    expect(database.project.name).toBe(name);
    expect(database.database.projectId).toBe(database.project.id);
    expect(database.database.database.id).toMatch(DATABASE_ID);
    expect(database.database.database.name).toBe(name);
    expect(database.database.connectionString.startsWith("postgres")).toBe(
      true,
    );
  });
});
