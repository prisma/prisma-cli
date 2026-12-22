/**
 * `prisma studio`: connection resolution, the command's failures before
 * anything connects, the local server's request guards, its BFF answers
 * against a fake executor, and a SQLite database opened end to end.
 *
 * The happy path against a real Prisma Postgres database, through the
 * shipped binary, is e2e/studio.e2e.ts.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Executor } from "@prisma/studio-core/data";
import type { StudioBFFRequest } from "@prisma/studio-core/data/bff";
import { afterAll, describe, expect, it } from "vitest";
import { buildCli } from "../src/cli";
import { findAssetDirectory } from "../src/commands/studio/assets";
import { studioCommand } from "../src/commands/studio/command";
import { configuredConnection } from "../src/commands/studio/config";
import { redactIn, resolveConnection } from "../src/commands/studio/connection";
import { openDatabase } from "../src/commands/studio/database";
import {
  handleBffRequest,
  isTrustedRequest,
  type StudioServer,
  startStudioServer,
} from "../src/commands/studio/server";
import { outputSchemaFor } from "../src/result-schemas";
import { assembleRuntime, type HostProcess } from "../src/runtime";
import { envelopeFromStdout } from "./helpers/json-output";
import { printedResult } from "./helpers/printed-result";

const WORK_DIR = mkdtempSync(join(tmpdir(), "studio-"));
const CONFIG_HOME = join(WORK_DIR, "config-home");

afterAll(() => {
  rmSync(WORK_DIR, { recursive: true, force: true });
});

describe("resolveConnection", () => {
  it("names the provider by the URL's scheme", () => {
    for (const [url, provider] of [
      ["postgresql://app@localhost/db", "postgres"],
      ["postgres://app@localhost/db", "postgres"],
      ["mysql://app@localhost/db", "mysql"],
      ["file:/data/dev.db", "sqlite"],
    ] as const) {
      const resolved = resolveConnection(url, WORK_DIR);
      expect(resolved.isOk() && resolved.value.provider).toBe(provider);
    }
  });

  it("asks for a connection when none is given", () => {
    for (const value of [undefined, "", "  ", { url: "postgres://x" }]) {
      const resolved = resolveConnection(value, WORK_DIR);
      expect(resolved.isErr() && resolved.error.code).toBe(
        "STUDIO.CONNECTION_REQUIRED",
      );
    }
  });

  it("refuses a URL it has no driver for, naming only the scheme", () => {
    const resolved = resolveConnection(
      "prisma+postgres://accelerate.prisma-data.net/?api_key=k",
      WORK_DIR,
    );
    expect(resolved.isErr() && resolved.error.code).toBe(
      "STUDIO.UNSUPPORTED_DATABASE",
    );
    expect(resolved.isErr() && resolved.error.meta).toEqual({
      scheme: "prisma+postgres:",
    });
  });

  it("never echoes a string that is not a URL, which can hold a password", () => {
    const resolved = resolveConnection("//app:s3cr3t@localhost/shop", WORK_DIR);
    expect(resolved.isErr() && resolved.error.code).toBe(
      "STUDIO.UNSUPPORTED_DATABASE",
    );
    expect(JSON.stringify(resolved.isErr() && resolved.error)).not.toContain(
      "s3cr3t",
    );
  });

  it("resolves a relative SQLite path against the base directory", () => {
    const resolved = resolveConnection("file:./prisma/dev.db?mode=ro", "/app");
    expect(resolved.isOk() && resolved.value.target).toBe(
      resolve("/app", "prisma", "dev.db"),
    );
  });

  it("hides the password, in the URL and in query parameters", () => {
    const resolved = resolveConnection(
      "postgresql://app:s3cr3t@db.example.com:5432/shop?sslmode=require&sslpassword=k3y",
      WORK_DIR,
    );
    if (resolved.isErr()) {
      throw resolved.error;
    }
    expect(resolved.value.redacted).toBe(
      "postgresql://app:****@db.example.com:5432/shop?sslmode=require&sslpassword=****",
    );
    expect(redactIn("auth failed for s3cr3t / k3y", resolved.value)).toBe(
      "auth failed for **** / ****",
    );

    const inQuery = resolveConnection(
      "mysql://app@db.example.com/shop?password=s3cr3t",
      WORK_DIR,
    );
    expect(inQuery.isOk() && inQuery.value.redacted).toBe(
      "mysql://app@db.example.com/shop?password=****",
    );
  });

  it("redacts encoded passwords from driver errors in both forms", () => {
    const resolved = resolveConnection(
      "postgresql://app:p%40ss@db.example/app?password=s%33cr%33t",
      WORK_DIR,
    );
    if (resolved.isErr()) {
      throw resolved.error;
    }
    expect(resolved.value.redacted).toBe(
      "postgresql://app:****@db.example/app?password=****",
    );
    expect(
      redactIn(
        "failed for postgresql://app:p%40ss@db.example/app?password=s%33cr%33t (p@ss, s3cr3t)",
        resolved.value,
      ),
    ).toBe(
      "failed for postgresql://app:****@db.example/app?password=**** (****, ****)",
    );
  });

  it("redacts every value of a repeated password parameter, and encoded names", () => {
    const repeated = resolveConnection(
      "postgresql://app@db.example/app?password=&password=s3cr3t",
      WORK_DIR,
    );
    expect(repeated.isOk() && repeated.value.redacted).not.toContain("s3cr3t");

    const encodedName = resolveConnection(
      "postgresql://app@db.example/app?pa%73sword=s3cr3t",
      WORK_DIR,
    );
    if (encodedName.isErr()) {
      throw encodedName.error;
    }
    expect(encodedName.value.redacted).not.toContain("s3cr3t");
    expect(redactIn("raw: pa%73sword=s3cr3t", encodedName.value)).toBe(
      "raw: pa%73sword=****",
    );
  });

  it("matches a password parameter name with a malformed escape as URLSearchParams does", () => {
    const resolved = resolveConnection(
      "postgresql://app@db.example/app?p%61ss%zz=s3cr3t",
      WORK_DIR,
    );
    if (resolved.isErr()) {
      throw resolved.error;
    }
    expect(resolved.value.redacted).not.toContain("s3cr3t");
    expect(redactIn("raw: p%61ss%zz=s3cr3t", resolved.value)).toBe(
      "raw: p%61ss%zz=****",
    );
  });

  it("redacts a password whose escapes do not decode, as written", () => {
    const resolved = resolveConnection(
      "postgres://app:50%zz@localhost/db",
      WORK_DIR,
    );
    expect(resolved.isOk() && resolved.value.redacted).toBe(
      "postgres://app:****@localhost/db",
    );
    expect(resolved.isOk() && resolved.value.secrets).toContain("50%zz");
  });

  it("leaves a URL without a password alone", () => {
    const resolved = resolveConnection("postgres://localhost/shop", WORK_DIR);
    expect(resolved.isOk() && resolved.value.redacted).toBe(
      "postgres://localhost/shop",
    );
  });
});

describe("configuredConnection", () => {
  function writeConfig(dir: string, orm: string, chained = false) {
    mkdirSync(dir, { recursive: true });
    const parent = chained ? ` parent: "../prisma.config.ts",` : "";
    writeFileSync(
      join(dir, "prisma.config.ts"),
      `export default { $prismaConfig: 1,${parent} orm: ${orm} };\n`,
    );
  }

  it("reads orm.db.connection from prisma.config.ts without the rest of the orm section", async () => {
    const dir = join(WORK_DIR, "with-config");
    writeConfig(
      dir,
      `{ db: { connection: "postgresql://cfg@localhost/app" } }`,
    );
    const configured = await configuredConnection(dir, undefined);
    expect(configured.isOk() && configured.value).toEqual({
      value: "postgresql://cfg@localhost/app",
      baseDir: dir,
    });
  });

  it("merges the chain as the engine does: a nearer db replaces the parent's", async () => {
    const parent = join(WORK_DIR, "chain");
    writeConfig(parent, `{ db: { connection: "file:./parent.db" } }`);

    const inherits = join(parent, "inherits");
    writeConfig(inherits, `{ migrations: { dir: "m" } }`, true);
    const inherited = await configuredConnection(inherits, undefined);
    expect(inherited.isOk() && inherited.value).toEqual({
      value: "file:./parent.db",
      baseDir: parent,
    });

    const overrides = join(parent, "overrides");
    writeConfig(overrides, "{ db: {} }", true);
    const overridden = await configuredConnection(overrides, undefined);
    expect(overridden.isOk() && overridden.value.value).toBeUndefined();
  });

  it("answers undefined where no config exists", async () => {
    const dir = join(WORK_DIR, "no-config");
    mkdirSync(dir, { recursive: true });
    const configured = await configuredConnection(dir, undefined);
    expect(configured.isOk() && configured.value.value).toBeUndefined();
  });
});

describe("findAssetDirectory", () => {
  it("names every place it looked when the bundle is missing", () => {
    const nowhere = join(WORK_DIR, "nowhere");
    expect(() => findAssetDirectory([nowhere])).toThrow(nowhere);
  });
});

describe("isTrustedRequest", () => {
  const port = 5555;

  it("accepts the page's own requests", () => {
    expect(isTrustedRequest({ host: "localhost:5555" }, port)).toBe(true);
    expect(
      isTrustedRequest(
        { host: "127.0.0.1:5555", origin: "http://127.0.0.1:5555" },
        port,
      ),
    ).toBe(true);
    expect(
      isTrustedRequest(
        { host: "localhost:5555", origin: "http://localhost:5555" },
        port,
      ),
    ).toBe(true);
  });

  it("refuses another site's page, even one rebound to this address", () => {
    expect(
      isTrustedRequest(
        { host: "localhost:5555", origin: "http://evil.example" },
        port,
      ),
    ).toBe(false);
    expect(isTrustedRequest({ host: "evil.example:5555" }, port)).toBe(false);
    expect(isTrustedRequest({ host: "localhost:5556" }, port)).toBe(false);
    expect(isTrustedRequest({}, port)).toBe(false);
    expect(
      isTrustedRequest({ host: "localhost:5555", origin: "null" }, port),
    ).toBe(false);
  });

  it("accepts the authority a browser sends for port 80, which omits it", () => {
    expect(
      isTrustedRequest({ host: "localhost", origin: "http://localhost" }, 80),
    ).toBe(true);
    expect(isTrustedRequest({ host: "localhost" }, port)).toBe(false);
  });
});

/** An executor that records what it ran and answers from a script. */
function fakeExecutor(
  answer: (sql: string) => Error | unknown[] = () => [{ ok: 1 }],
) {
  const ran: { sql: string; schema?: string }[] = [];
  const executor: Executor = {
    execute: async (query, options) => {
      ran.push({ sql: query.sql, schema: options?.schema });
      const result = answer(query.sql);
      return result instanceof Error ? [result] : [null, result as never];
    },
    executeTransaction: async (queries) => {
      for (const query of queries) {
        ran.push({ sql: query.sql });
      }
      return [null, queries.map(() => [] as never)];
    },
  };
  return { executor, ran };
}

const signal = new AbortController().signal;

function query(sql: string) {
  return { sql, parameters: [] };
}

describe("handleBffRequest", () => {
  it("runs a query in the schema the page asked for", async () => {
    const { executor, ran } = fakeExecutor();
    const answer = await handleBffRequest(
      { procedure: "query", query: query("select 1"), schema: "shop" },
      executor,
      signal,
    );
    expect(answer).toEqual([null, [{ ok: 1 }]]);
    expect(ran).toEqual([{ sql: "select 1", schema: "shop" }]);
  });

  it("serializes a query's error for the page", async () => {
    const { executor } = fakeExecutor(
      () => new Error("relation does not exist"),
    );
    const answer = await handleBffRequest(
      { procedure: "query", query: query("select * from nope") },
      executor,
      signal,
    );
    expect(answer).toEqual([
      { name: "Error", message: "relation does not exist" },
    ]);
  });

  it("stops a sequence at its first failure", async () => {
    const { executor, ran } = fakeExecutor((sql) =>
      sql === "first" ? new Error("first failed") : [],
    );
    const answer = await handleBffRequest(
      { procedure: "sequence", sequence: [query("first"), query("second")] },
      executor,
      signal,
    );
    expect(answer).toEqual([[{ name: "Error", message: "first failed" }]]);
    expect(ran.map((entry) => entry.sql)).toEqual(["first"]);
  });

  it("answers a sequence with one pair per query", async () => {
    const { executor } = fakeExecutor((sql) =>
      sql === "second" ? new Error("second failed") : [{ n: 1 }],
    );
    const answer = await handleBffRequest(
      { procedure: "sequence", sequence: [query("first"), query("second")] },
      executor,
      signal,
    );
    expect(answer).toEqual([
      [null, [{ n: 1 }]],
      [{ name: "Error", message: "second failed" }],
    ]);
  });

  it("runs a transaction's queries together", async () => {
    const { executor, ran } = fakeExecutor();
    const answer = await handleBffRequest(
      { procedure: "transaction", queries: [query("a"), query("b")] },
      executor,
      signal,
    );
    expect(answer).toEqual([null, [[], []]]);
    expect(ran.map((entry) => entry.sql)).toEqual(["a", "b"]);
  });

  it("reports SQL lint as unavailable when the executor has none", async () => {
    const { executor } = fakeExecutor();
    const answer = (await handleBffRequest(
      { procedure: "sql-lint", sql: "select" },
      executor,
      signal,
    )) as [{ message: string }];
    expect(answer[0].message).toContain("SQL lint");
  });

  it("knows no other procedure", async () => {
    const { executor } = fakeExecutor();
    const answer = await handleBffRequest(
      { procedure: "drop-everything" } as unknown as StudioBFFRequest,
      executor,
      signal,
    );
    expect(answer).toBeUndefined();
  });
});

describe("openDatabase", () => {
  it("opens a SQLite file and runs Studio's queries on it", async () => {
    const path = join(WORK_DIR, "shop.db");
    const seed = new DatabaseSync(path);
    seed.exec("create table item (id integer primary key, name text)");
    seed.exec("insert into item (name) values ('lamp')");
    seed.close();

    const connection = resolveConnection(`file:${path}`, WORK_DIR);
    if (connection.isErr()) {
      throw connection.error;
    }
    const database = await openDatabase(connection.value);
    if (database.isErr()) {
      throw database.error;
    }
    try {
      const answer = await handleBffRequest(
        { procedure: "query", query: query("select id, name from item") },
        database.value.executor,
        signal,
      );
      expect(answer).toEqual([null, [{ id: 1, name: "lamp" }]]);
    } finally {
      await database.value.close();
    }
  });
});

describe("the local server", () => {
  async function withServer(
    test: (server: StudioServer, ran: { sql: string }[]) => Promise<void>,
  ) {
    const assetDir = join(WORK_DIR, "assets");
    mkdirSync(assetDir, { recursive: true });
    writeFileSync(join(assetDir, "studio.js"), "console.log('studio');");
    writeFileSync(join(assetDir, "studio.css"), "body{}");
    const { executor, ran } = fakeExecutor();
    const started = await startStudioServer({
      executor,
      provider: "postgres",
      assetDir,
      port: undefined,
      // Any free port: the test must not depend on 5555 being free.
      preferredPort: 0,
    });
    if (started.isErr()) {
      throw started.error;
    }
    try {
      await test(started.value, ran);
    } finally {
      await started.value.close();
    }
  }

  function post(server: StudioServer, body: string, headers = {}) {
    return fetch(`${server.url}/bff`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body,
    });
  }

  it("serves the page and the bundle, and runs the page's queries", async () => {
    await withServer(async (server, ran) => {
      const page = await fetch(`${server.url}/`);
      expect(page.status).toBe(200);
      const html = await page.text();
      expect(html).toContain('<script type="module" src="/studio.js">');
      expect(html).toContain('data-provider="postgres"');
      expect(await (await fetch(`${server.url}/studio.js`)).text()).toBe(
        "console.log('studio');",
      );

      const response = await post(
        server,
        JSON.stringify({ procedure: "query", query: query("select 1") }),
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual([null, [{ ok: 1 }]]);
      expect(ran).toEqual([{ sql: "select 1", schema: undefined }]);
    });
  });

  it("refuses another site's request and runs nothing", async () => {
    await withServer(async (server, ran) => {
      const response = await post(
        server,
        JSON.stringify({
          procedure: "query",
          query: query("drop table users"),
        }),
        { Origin: "http://evil.example" },
      );
      expect(response.status).toBe(403);
      expect(ran).toEqual([]);
    });
  });

  it("refuses a body that is not JSON-typed, which a form could send", async () => {
    await withServer(async (server, ran) => {
      const response = await post(
        server,
        JSON.stringify({ procedure: "query", query: query("select 1") }),
        { "Content-Type": "text/plain" },
      );
      expect(response.status).toBe(415);
      expect(ran).toEqual([]);
    });
  });

  it("answers 400 to malformed JSON and unknown procedures", async () => {
    await withServer(async (server) => {
      expect((await post(server, "{")).status).toBe(400);
      expect((await post(server, '{"procedure":"nope"}')).status).toBe(400);
    });
  });

  it("answers 404 for anything else", async () => {
    await withServer(async (server) => {
      expect((await fetch(`${server.url}/package.json`)).status).toBe(404);
    });
  });

  it("reports a port another program holds", async () => {
    await withServer(async (server) => {
      const second = await startStudioServer({
        executor: fakeExecutor().executor,
        provider: "postgres",
        assetDir: WORK_DIR,
        port: server.port,
        preferredPort: 5555,
      });
      expect(second.isErr() && second.error.code).toBe("STUDIO.PORT_IN_USE");
    });
  });

  it("moves to a free port when the preferred one is taken and --port is left out", async () => {
    await withServer(async (server) => {
      const second = await startStudioServer({
        executor: fakeExecutor().executor,
        provider: "postgres",
        assetDir: WORK_DIR,
        port: undefined,
        preferredPort: server.port,
      });
      if (second.isErr()) {
        throw second.error;
      }
      expect(second.value.port).not.toBe(server.port);
      await second.value.close();
    });
  });
});

function makeProcess(argv: readonly string[], cwd: string) {
  const proc = {
    argv: ["node", "bin.js", ...argv],
    version: "v22.12.0",
    versions: { node: "22.12.0" },
    platform: "linux",
    arch: "x64",
    env: {
      PRISMA_DISABLE_TELEMETRY: "1",
      XDG_CONFIG_HOME: CONFIG_HOME,
      APPDATA: CONFIG_HOME,
    },
    cwd: () => cwd,
    stdoutText: "",
    stderrText: "",
    stdout: {
      isTTY: false,
      write(text: string) {
        proc.stdoutText += text;
      },
    },
    stderr: {
      isTTY: false,
      write(text: string) {
        proc.stderrText += text;
      },
    },
    stdin: {
      isTTY: false,
      async *[Symbol.asyncIterator]() {},
    } as unknown as HostProcess["stdin"],
    handlers: new Map<string, Set<() => void>>(),
    on(event: string, handler: () => void) {
      const set = proc.handlers.get(event) ?? new Set();
      proc.handlers.set(event, set.add(handler));
      return proc;
    },
    off(event: string, handler: () => void) {
      proc.handlers.get(event)?.delete(handler);
      return proc;
    },
    emit(event: string) {
      for (const handler of proc.handlers.get(event) ?? []) handler();
    },
    exit(code: number): never {
      throw new Error(`process.exit(${code})`);
    },
  };
  return proc;
}

async function runStudio(args: readonly string[]) {
  const dir = join(WORK_DIR, "empty");
  mkdirSync(dir, { recursive: true });
  const argv = ["studio", ...args, "--json"];
  const proc = makeProcess(argv, dir);
  const runtime = await assembleRuntime(proc as unknown as HostProcess);
  const exitCode = await buildCli().run(argv, runtime);
  const last = envelopeFromStdout(proc.stdoutText);
  if (last === undefined || last.ok) {
    throw new Error(`expected a failed result frame, got: ${proc.stdoutText}`);
  }
  return { exitCode, error: last.error };
}

describe("prisma studio", () => {
  it("publishes its result schema, and a run stopped with Ctrl-C prints a result that matches it", async () => {
    expect(studioCommand.outputSchema).toBe(outputSchemaFor("studio"));

    const path = join(WORK_DIR, "stopped.db");
    new DatabaseSync(path).close();
    const argv = ["studio", "--db", `file:${path}`, "--no-browser", "--json"];
    const proc = makeProcess(argv, WORK_DIR);
    const runtime = await assembleRuntime(proc as unknown as HostProcess);
    const run = buildCli().run(argv, runtime);
    await expect
      .poll(() => proc.stderrText + proc.stdoutText, { timeout: 10_000 })
      .toContain("Press Ctrl-C to stop it");
    proc.emit("SIGINT");

    expect(await run).toBe(130);
    expect(printedResult(proc.stdoutText)).toEqual({});
  });

  it("is a mounted command, not the Prisma 7 redirect", async () => {
    const { error } = await runStudio([]);
    expect(error.code).not.toBe("CLI.V7_COMMAND");
  });

  it("asks for a database in a directory with no config", async () => {
    const { exitCode, error } = await runStudio([]);
    expect(exitCode).toBe(2);
    expect(error.code).toBe("STUDIO.CONNECTION_REQUIRED");
  });

  it("refuses a database it has no driver for", async () => {
    const { error } = await runStudio(["--db", "sqlserver://localhost/db"]);
    expect(error.code).toBe("STUDIO.UNSUPPORTED_DATABASE");
  });

  it("refuses a SQLite path with no database file rather than creating one", async () => {
    const missing = join(WORK_DIR, "missing.db");
    const { error } = await runStudio(["--db", `file:${missing}`]);
    expect(error.code).toBe("STUDIO.CONNECTION_FAILED");
    expect(existsSync(missing)).toBe(false);
  });

  it("refuses a port outside 1-65535", async () => {
    const { error } = await runStudio([
      "--db",
      "postgresql://localhost/db",
      "--port",
      "70000",
    ]);
    expect(error.code).toBe("STUDIO.INVALID_PORT");
  });

  it("reports a database it cannot reach without printing the password", async () => {
    const { error } = await runStudio([
      "--db",
      // Port 1 on loopback: nothing listens there, so the connect fails fast.
      "postgresql://app:s3cr3t@127.0.0.1:1/db",
    ]);
    expect(error.code).toBe("STUDIO.CONNECTION_FAILED");
    expect(JSON.stringify(error)).not.toContain("s3cr3t");
    expect(error.meta).toEqual({
      connection: "postgresql://app:****@127.0.0.1:1/db",
    });
  });
});
