/**
 * `prisma studio` without a database: connection resolution, the
 * command's failures before anything connects, the local server's
 * request guards, and its BFF answers against a fake executor.
 *
 * The happy path against a real database, through the shipped binary,
 * is e2e/studio.e2e.ts.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { StreamEvent } from "@prisma/cli-engine";
import type { Executor } from "@prisma/studio-core/data";
import type { StudioBFFRequest } from "@prisma/studio-core/data/bff";
import { afterAll, describe, expect, it } from "vitest";
import { buildCli } from "../src/cli";
import { findAssetDirectory } from "../src/commands/studio/assets";
import { configuredConnection } from "../src/commands/studio/config";
import {
  redactConnection,
  resolveConnection,
} from "../src/commands/studio/connection";
import {
  handleBffRequest,
  isTrustedRequest,
  type StudioServer,
  startStudioServer,
} from "../src/commands/studio/server";
import { assembleRuntime, type HostProcess } from "../src/runtime";

const WORK_DIR = mkdtempSync(join(tmpdir(), "studio-"));
const CONFIG_HOME = join(WORK_DIR, "config-home");

afterAll(() => {
  rmSync(WORK_DIR, { recursive: true, force: true });
});

describe("resolveConnection", () => {
  it("takes --db over the config's db.connection", () => {
    const resolved = resolveConnection(
      "postgresql://flag@localhost/db",
      "postgresql://config@localhost/db",
    );
    expect(resolved.isOk() && resolved.value).toBe(
      "postgresql://flag@localhost/db",
    );
  });

  it("falls back to the config's db.connection", () => {
    const resolved = resolveConnection(
      undefined,
      "postgres://config@localhost/db",
    );
    expect(resolved.isOk() && resolved.value).toBe(
      "postgres://config@localhost/db",
    );
  });

  it("asks for a connection when neither gives one", () => {
    for (const config of [undefined, "", { url: "postgres://x" }]) {
      const resolved = resolveConnection(undefined, config);
      expect(resolved.isErr() && resolved.error.code).toBe(
        "STUDIO.CONNECTION_REQUIRED",
      );
    }
  });

  it("refuses anything but a PostgreSQL URL, naming the scheme", () => {
    for (const [url, scheme] of [
      ["mysql://u:p@localhost/db", "mysql"],
      ["file:./dev.db", "file"],
      [
        "prisma+postgres://accelerate.prisma-data.net/?api_key=k",
        "prisma+postgres",
      ],
    ] as const) {
      const resolved = resolveConnection(url, undefined);
      expect(resolved.isErr() && resolved.error.code).toBe(
        "STUDIO.UNSUPPORTED_DATABASE",
      );
      expect(resolved.isErr() && resolved.error.meta).toEqual({ scheme });
    }
  });
});

describe("redactConnection", () => {
  it("hides the password and keeps everything else", () => {
    expect(
      redactConnection(
        "postgresql://app:s3cr3t@db.example.com:5432/shop?sslmode=require",
      ),
    ).toBe("postgresql://app:****@db.example.com:5432/shop?sslmode=require");
  });

  it("leaves a URL without a password alone", () => {
    expect(redactConnection("postgres://localhost/shop")).toBe(
      "postgres://localhost/shop",
    );
  });
});

describe("configuredConnection", () => {
  it("reads orm.db.connection from prisma.config.ts without the rest of the orm section", async () => {
    const dir = join(WORK_DIR, "with-config");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "prisma.config.ts"),
      `export default { $prismaConfig: 1, orm: { db: { connection: "postgresql://cfg@localhost/app" } } };\n`,
    );
    const configured = await configuredConnection(dir, undefined);
    expect(configured.isOk() && configured.value).toBe(
      "postgresql://cfg@localhost/app",
    );
  });

  it("answers undefined where no config exists", async () => {
    const dir = join(WORK_DIR, "no-config");
    mkdirSync(dir, { recursive: true });
    const configured = await configuredConnection(dir, undefined);
    expect(configured.isOk()).toBe(true);
    expect(configured.isOk() && configured.value).toBeUndefined();
  });
});

describe("findAssetDirectory", () => {
  it("names every place it looked when the bundle is missing", () => {
    const found = findAssetDirectory([join(WORK_DIR, "nowhere")]);
    expect(found.isErr() && found.error.code).toBe("STUDIO.ASSETS_MISSING");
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
      expect(await page.text()).toContain(
        '<script type="module" src="/studio.js">',
      );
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
    on() {
      return proc;
    },
    off() {
      return proc;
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
  const frames = proc.stdoutText
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as StreamEvent);
  const last = frames.at(-1);
  if (last?.kind !== "result" || last.envelope.ok) {
    throw new Error(`expected a failed result frame, got: ${proc.stdoutText}`);
  }
  return { exitCode, error: last.envelope.error };
}

describe("prisma studio", () => {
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
    const { error } = await runStudio(["--db", "mysql://u:p@localhost/db"]);
    expect(error.code).toBe("STUDIO.UNSUPPORTED_DATABASE");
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
