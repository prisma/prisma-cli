import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
/**
 * D3: the installsPackages capability — ctx.packages, the structured
 * failure, redaction, and the events both operations frame. Every run
 * goes through createTestCli with a scripted runner, so no real package
 * manager is involved.
 */
import {
  defineCommand,
  type EngineEvent,
  type PackageManagerRunner,
  type PackageManagerRunResult,
  type PackageOperations,
} from "@prisma/cli-engine";
import {
  type CliStructuredError,
  notOk,
  ok,
  type Result,
} from "@prisma/cli-engine/protocol";
import { createTestCli } from "@prisma/cli-engine/testing";
import { describe, expect, test } from "vitest";
import { redactSecrets } from "../src/execution/redaction";

describe("redactSecrets", () => {
  test("a URL's userinfo goes and the rest of the URL stays", () => {
    expect(
      redactSecrets("npm ERR! 401 https://bot:s3cret@registry.acme.dev/prisma"),
    ).toBe("npm ERR! 401 https://…@registry.acme.dev/prisma");
  });

  test("a bare username is userinfo too", () => {
    expect(redactSecrets("git+ssh://deploy@github.com/acme/app.git")).toBe(
      "git+ssh://…@github.com/acme/app.git",
    );
  });

  test("a password containing @ goes whole, not up to its first @", () => {
    expect(
      redactSecrets("npm ERR! https://bot:p@ssw0rd-secret@registry.acme.dev/x"),
    ).toBe("npm ERR! https://…@registry.acme.dev/x");
  });

  test("a password of nothing but @ goes whole too", () => {
    expect(
      redactSecrets("https://bot:p@ss@w0rd@more@registry.acme.dev/prisma"),
    ).toBe("https://…@registry.acme.dev/prisma");
  });

  test("an @ in the path of a URL that has no userinfo is left alone", () => {
    const url = "https://registry.acme.dev/scoped/@acme/pkg/-/pkg-1.0.0.tgz";

    expect(redactSecrets(url)).toBe(url);
  });

  test("an @ in the query of a URL that has no userinfo is left alone", () => {
    const url = "https://registry.acme.dev?maintainer=dev@acme.dev";

    expect(redactSecrets(url)).toBe(url);
  });

  test("the port, path, query and encoding around the userinfo survive", () => {
    expect(
      redactSecrets("https://bot:dGVzdA==@registry.acme.dev:443/a/./b%2Fc?q=1"),
    ).toBe("https://…@registry.acme.dev:443/a/./b%2Fc?q=1");
  });

  test("a URL ending a sentence keeps its punctuation", () => {
    expect(
      redactSecrets("npm ERR! see https://bot:s3cret@registry.acme.dev/x."),
    ).toBe("npm ERR! see https://…@registry.acme.dev/x.");
  });

  test("a URL wrapped in quotes or parentheses keeps its wrapper", () => {
    expect(
      redactSecrets(
        'fetch "https://bot:s3cret@acme.dev/x" (https://ci:tok@acme.dev/y)',
      ),
    ).toBe('fetch "https://…@acme.dev/x" (https://…@acme.dev/y)');
  });

  test("two URLs separated by a comma are both redacted", () => {
    expect(redactSecrets("https://a:b@one.dev/x,https://c:d@two.dev/y")).toBe(
      "https://…@one.dev/x,https://…@two.dev/y",
    );
  });

  test("prose punctuation inside a password does not end the userinfo", () => {
    expect(
      redactSecrets("npm ERR! https://bot:p(ss,w0rd;@registry.acme.dev/x"),
    ).toBe("npm ERR! https://…@registry.acme.dev/x");
  });

  test("a word that merely contains a colon is not a URL", () => {
    const line = "pnpm: prisma@workspace:* failed at index.js:1:2";

    expect(redactSecrets(line)).toBe(line);
  });

  test("a URL cut short of its scheme is not one, so it is passed through", () => {
    // What the 64 KiB stderr bound would leave if it cut inside `https://`.
    // The bin trims its tail forward to a line boundary so this cannot
    // reach here; `ci:` parses as a scheme with an opaque path, which
    // carries no userinfo to redact.
    const cut = "ci:s3cret@registry.acme.dev/prisma";

    expect(redactSecrets(cut)).toBe(cut);
  });

  test("assignments whose name says secret lose their value", () => {
    expect(
      redactSecrets(
        "NPM_TOKEN=abc123 PRISMA_API_KEY=xyz ci_secret=q MY_PASSWORD=hunter2",
      ),
    ).toBe("NPM_TOKEN=… PRISMA_API_KEY=… ci_secret=… MY_PASSWORD=…");
  });

  test("npm's own camelCase secret name is one of them", () => {
    expect(
      redactSecrets("//registry.acme.dev/:_authToken=npm_abc123 --loglevel=x"),
    ).toBe("//registry.acme.dev/:_authToken=… --loglevel=x");
  });

  test("a name that merely contains a secret word keeps its value", () => {
    expect(
      redactSecrets("monkey=1 keyword=x tokenizer=on passwords_ok=2"),
    ).toBe("monkey=1 keyword=x tokenizer=on passwords_ok=2");
  });

  test("a quoted value goes whole, so nothing after the space survives", () => {
    expect(redactSecrets('AUTH_TOKEN="one two" --frozen-lockfile')).toBe(
      "AUTH_TOKEN=… --frozen-lockfile",
    );
  });

  test("an assignment that names nothing secret is left alone", () => {
    expect(redactSecrets("npm_config_registry=https://registry.acme.dev")).toBe(
      "npm_config_registry=https://registry.acme.dev",
    );
  });

  test("a header's value goes, and the scheme in front of it goes with it", () => {
    expect(
      redactSecrets("npm http fetch Authorization: Bearer eyJhbGci.payload"),
    ).toBe("npm http fetch Authorization: …");
  });

  test("a flag whose name says secret loses the word after it", () => {
    expect(redactSecrets("npm add --auth-token npm_abc123 --token xyz")).toBe(
      "npm add --auth-token … --token …",
    );
  });

  test("a flag that merely contains a secret word keeps its value", () => {
    expect(redactSecrets("pnpm add --keyring gnome --dev prisma")).toBe(
      "pnpm add --keyring gnome --dev prisma",
    );
  });

  test("the flag after a secret flag is the next flag, not its value", () => {
    expect(redactSecrets("npm add --token --registry https://acme.dev")).toBe(
      "npm add --token --registry https://acme.dev",
    );
  });

  /** Spec §5: the ORM's pnpm-to-npm fallback matches these out of
   *  meta.stderrTail, so redaction must not touch any of them. */
  test("the error text a caller's retry predicate matches survives", () => {
    const stderr = [
      'ERR_PNPM_WORKSPACE_PKG_NOT_FOUND  In app: "prisma@workspace:*" is in the dependencies but no package named prisma is present',
      "ERR_PNPM_NO_MATCHING_VERSION  No matching version found for @prisma/client@catalog:default",
      "No matching version found for prisma@catalog:default in the catalog",
      "workspace:* is not a valid version",
      "catalog: is not a valid spec",
    ].join("\n");

    expect(redactSecrets(stderr)).toBe(stderr);
  });
});

interface SeenRun {
  readonly file: string;
  readonly args: readonly string[];
  readonly cwd: string;
}

function recorder(
  result: PackageManagerRunResult = { exitCode: 0, stderr: "" },
): { readonly runs: SeenRun[]; readonly runner: PackageManagerRunner } {
  const runs: SeenRun[] = [];
  return {
    runs,
    runner: async ({ file, args, cwd }) => {
      runs.push({ file, args: [...args], cwd });
      return result;
    },
  };
}

/** A command that performs one operation and reports its outcome as the
 *  command's own: success presents nothing, because the operation hands
 *  back nothing; notOk hands the engine the structured failure verbatim. */
function installer(
  operation: (
    packages: PackageOperations,
  ) => Promise<Result<void, CliStructuredError>>,
) {
  return defineCommand({
    help: { summary: "Installs packages" },
    installsPackages: true,
    handler: async (_args, ctx) => {
      const outcome = await operation(ctx.packages);
      if (!outcome.ok) {
        return notOk(outcome.failure);
      }
      return ok(
        ctx.present(
          { data: null },
          {
            human: () => [],
            stdout: () => [],
            json: () => null,
            next: () => [],
          },
        ),
      );
    },
  });
}

describe("the installsPackages capability", () => {
  test("declared: ctx.packages is on the context", async () => {
    let present: boolean | undefined;
    const toy = defineCommand({
      help: { summary: "Installs packages" },
      installsPackages: true,
      handler: async (_args, ctx) => {
        present = "packages" in ctx;
        return ok(
          ctx.present(
            { data: null },
            {
              human: () => [],
              stdout: () => [],
              json: () => null,
              next: () => [],
            },
          ),
        );
      },
    });
    const cli = createTestCli({ commands: { toy } });

    const { exitCode } = await cli.run(["toy"]);

    expect(exitCode).toBe(0);
    expect(present).toBe(true);
  });

  test("undeclared: packages is absent from the context", async () => {
    let present: boolean | undefined;
    const toy = defineCommand({
      help: { summary: "Installs nothing" },
      handler: async (_args, ctx) => {
        present = "packages" in ctx;
        return ok(
          ctx.present(
            { data: null },
            {
              human: () => [],
              stdout: () => [],
              json: () => null,
              next: () => [],
            },
          ),
        );
      },
    });
    const cli = createTestCli({ commands: { toy } });

    const { exitCode } = await cli.run(["toy"]);

    expect(exitCode).toBe(0);
    expect(present).toBe(false);
  });
});

describe("ctx.packages.install", () => {
  test("runs the manager's own add in the run's cwd", async () => {
    const { runs, runner } = recorder();
    const cli = createTestCli({
      commands: {
        toy: installer((packages) =>
          packages.install({ packages: ["prisma@latest"], dev: true }),
        ),
      },
      packageManager: "pnpm",
      packageManagerRunner: runner,
    });

    const { exitCode } = await cli.run(["toy"], { cwd: "/project" });

    expect(exitCode).toBe(0);
    expect(runs).toEqual([
      { file: "pnpm", args: ["add", "-D", "prisma@latest"], cwd: "/project" },
    ]);
  });

  test("the manager override is what the caller's retry needs", async () => {
    const { runs, runner } = recorder();
    const cli = createTestCli({
      commands: {
        toy: installer((packages) =>
          packages.install({ packages: ["prisma"], manager: "npm" }),
        ),
      },
      packageManager: "pnpm",
      packageManagerRunner: runner,
    });

    await cli.run(["toy"], { cwd: "/project" });

    expect(runs).toEqual([
      { file: "npm", args: ["add", "prisma"], cwd: "/project" },
    ]);
  });

  test("a cwd of its own overrides the run's", async () => {
    const { runs, runner } = recorder();
    const cli = createTestCli({
      commands: {
        toy: installer((packages) =>
          packages.install({ packages: ["prisma"], cwd: "/elsewhere" }),
        ),
      },
      packageManager: "npm",
      packageManagerRunner: runner,
    });

    await cli.run(["toy"], { cwd: "/project" });

    expect(runs).toEqual([
      { file: "npm", args: ["add", "prisma"], cwd: "/elsewhere" },
    ]);
  });
});

describe("ctx.packages.run", () => {
  test("runs a package's bin once, without adding a dependency", async () => {
    const { runs, runner } = recorder();
    const cli = createTestCli({
      commands: {
        toy: installer((packages) =>
          packages.run({ package: "skills@latest", args: ["add", "-y"] }),
        ),
      },
      packageManager: "pnpm",
      packageManagerRunner: runner,
    });

    const { exitCode } = await cli.run(["toy"], { cwd: "/project" });

    expect(exitCode).toBe(0);
    expect(runs).toEqual([
      {
        file: "pnpm",
        args: ["dlx", "skills@latest", "add", "-y"],
        cwd: "/project",
      },
    ]);
  });
});

describe("the events an operation frames", () => {
  test("one step pair around it, the manager's own output inside", async () => {
    const runner: PackageManagerRunner = async ({ onOutput }) => {
      onOutput("data", "Packages: +2\n");
      onOutput("diagnostic", "WARN deprecated sub");
      onOutput("diagnostic", "dependency\n");
      return { exitCode: 0, stderr: "" };
    };
    const cli = createTestCli({
      commands: {
        toy: installer((packages) =>
          packages.install({ packages: ["prisma"] }),
        ),
      },
      packageManager: "pnpm",
      packageManagerRunner: runner,
    });

    const { events } = await cli.run(["toy"]);

    expect(events).toEqual<EngineEvent[]>([
      { kind: "step-started", step: "pnpm add prisma" },
      {
        kind: "output",
        source: "pnpm",
        channel: "data",
        line: "Packages: +2",
      },
      {
        kind: "output",
        source: "pnpm",
        channel: "diagnostic",
        line: "WARN deprecated subdependency",
      },
      { kind: "step-finished", step: "pnpm add prisma", outcome: "ok" },
    ]);
  });

  test("a trailing chunk with no newline still reaches the user", async () => {
    const runner: PackageManagerRunner = async ({ onOutput }) => {
      onOutput("diagnostic", "resolving…");
      return { exitCode: 0, stderr: "" };
    };
    const cli = createTestCli({
      commands: {
        toy: installer((packages) =>
          packages.install({ packages: ["prisma"] }),
        ),
      },
      packageManager: "npm",
      packageManagerRunner: runner,
    });

    const { events } = await cli.run(["toy"]);

    expect(events).toContainEqual({
      kind: "output",
      source: "npm",
      channel: "diagnostic",
      line: "resolving…",
    });
  });

  test("a secret the manager printed does not reach the event stream", async () => {
    const runner: PackageManagerRunner = async ({ onOutput }) => {
      onOutput(
        "diagnostic",
        "npm ERR! 401 https://bot:s3cret@registry.acme.dev\n",
      );
      return { exitCode: 0, stderr: "" };
    };
    const cli = createTestCli({
      commands: {
        toy: installer((packages) =>
          packages.install({ packages: ["prisma"] }),
        ),
      },
      packageManager: "npm",
      packageManagerRunner: runner,
    });

    const { events } = await cli.run(["toy"]);

    expect(events).toContainEqual({
      kind: "output",
      source: "npm",
      channel: "diagnostic",
      line: "npm ERR! 401 https://…@registry.acme.dev",
    });
  });

  test("a failed manager finishes the step as failed", async () => {
    const { runner } = recorder({ exitCode: 1, stderr: "boom" });
    const cli = createTestCli({
      commands: {
        toy: installer((packages) =>
          packages.install({ packages: ["prisma"] }),
        ),
      },
      packageManager: "npm",
      packageManagerRunner: runner,
    });

    const { events } = await cli.run(["toy"]);

    expect(events).toContainEqual({
      kind: "step-finished",
      step: "npm add prisma",
      outcome: "failed",
    });
  });
});

describe("ctx.packages.installDependencies", () => {
  // Each may change the lockfile, because the caller just changed
  // package.json: pnpm refuses to when CI is set unless told. Yarn 1
  // does not lock in CI; Yarn 2 and later, below.
  test.each([
    ["npm", { file: "npm", args: ["install"] }, "npm install"],
    [
      "pnpm",
      { file: "pnpm", args: ["install", "--no-frozen-lockfile"] },
      "pnpm install --no-frozen-lockfile",
    ],
    ["yarn", { file: "yarn", args: ["install"] }, "yarn install"],
    ["bun", { file: "bun", args: ["install"] }, "bun install"],
  ] as const)("%s installs what package.json lists, naming no package and allowing the lockfile to change", async (manager, spawned, line) => {
    const { runs, runner } = recorder();
    const cli = createTestCli({
      commands: {
        toy: installer((packages) => packages.installDependencies({})),
      },
      packageManager: manager,
      packageManagerRunner: runner,
    });

    const { exitCode, events } = await cli.run(["toy"], { cwd: "/project" });

    expect(exitCode).toBe(0);
    expect(runs).toEqual([{ ...spawned, cwd: "/project" }]);
    expect(events[0]).toEqual({ kind: "step-started", step: line });
  });

  test("takes no request at all, and announces the plain install as its step", async () => {
    const { runs, runner } = recorder();
    const cli = createTestCli({
      commands: {
        toy: installer((packages) => packages.installDependencies()),
      },
      packageManager: "pnpm",
      packageManagerRunner: runner,
    });

    const { exitCode, events } = await cli.run(["toy"], { cwd: "/project" });

    expect(exitCode).toBe(0);
    expect(runs).toEqual([
      {
        file: "pnpm",
        args: ["install", "--no-frozen-lockfile"],
        cwd: "/project",
      },
    ]);
    expect(events).toEqual<EngineEvent[]>([
      { kind: "step-started", step: "pnpm install --no-frozen-lockfile" },
      {
        kind: "step-finished",
        step: "pnpm install --no-frozen-lockfile",
        outcome: "ok",
      },
    ]);
  });

  test("Yarn 2 and later get --no-immutable, which Yarn 1 does not know", async () => {
    const project = await mkdtemp(join(tmpdir(), "yarn-berry-"));
    try {
      await writeFile(
        join(project, "package.json"),
        JSON.stringify({ name: "app", packageManager: "yarn@4.5.0" }),
      );
      const { runs, runner } = recorder({ exitCode: 1, stderr: "YN0028" });
      const cli = createTestCli({
        commands: {
          toy: installer((packages) => packages.installDependencies()),
        },
        packageManager: "yarn",
        packageManagerRunner: runner,
      });

      const { envelope } = await cli.run(["toy", "--json"], { cwd: project });

      expect(runs).toEqual([
        { file: "yarn", args: ["install", "--no-immutable"], cwd: project },
      ]);
      expect(envelope).toMatchObject({
        error: {
          code: "CLI.PACKAGE_MANAGER_FAILED",
          meta: { command: "yarn install --no-immutable" },
          nextActions: [{ command: "yarn install --no-immutable" }],
        },
      });
    } finally {
      await rm(project, { recursive: true, force: true });
    }
  });

  test("runs alone: an install begun while it runs is a caller bug", async () => {
    const { runner } = recorder();
    const toy = defineCommand({
      help: { summary: "Installs twice at once" },
      installsPackages: true,
      handler: async (_args, ctx) => {
        const settled = await Promise.allSettled([
          ctx.packages.installDependencies(),
          ctx.packages.install({ packages: ["prisma"] }),
        ]);
        const rejected = settled.find(
          (outcome) => outcome.status === "rejected",
        );
        if (rejected !== undefined) {
          throw rejected.reason;
        }
        return ok(
          ctx.present(
            { data: null },
            {
              human: () => [],
              stdout: () => [],
              json: () => null,
              next: () => [],
            },
          ),
        );
      },
    });
    const cli = createTestCli({
      commands: { toy },
      packageManager: "npm",
      packageManagerRunner: runner,
    });

    const { exitCode, envelope } = await cli.run(["toy", "--json"]);

    expect(exitCode).toBe(1);
    expect(envelope).toMatchObject({
      error: {
        code: "CLI.INTERNAL_ERROR",
        summary:
          "@prisma/cli-engine: ctx.packages runs one operation at a time, so two package managers can never write one project at once",
      },
    });
  });

  test("takes a cwd and a manager of its own", async () => {
    const { runs, runner } = recorder();
    const cli = createTestCli({
      commands: {
        toy: installer((packages) =>
          packages.installDependencies({ cwd: "/elsewhere", manager: "npm" }),
        ),
      },
      packageManager: "pnpm",
      packageManagerRunner: runner,
    });

    await cli.run(["toy"], { cwd: "/project" });

    expect(runs).toEqual([
      { file: "npm", args: ["install"], cwd: "/elsewhere" },
    ]);
  });

  test("a failure is an install failure whose remedy is the same command", async () => {
    const { runner } = recorder({ exitCode: 1, stderr: "ERESOLVE" });
    const cli = createTestCli({
      commands: {
        toy: installer((packages) => packages.installDependencies({})),
      },
      packageManager: "npm",
      packageManagerRunner: runner,
    });

    const { exitCode, envelope } = await cli.run(["toy", "--json"]);

    expect(exitCode).toBe(2);
    expect(envelope).toMatchObject({
      ok: false,
      error: {
        code: "CLI.PACKAGE_MANAGER_FAILED",
        summary: "Installing packages with npm failed.",
        meta: { form: "install", manager: "npm", command: "npm install" },
        nextActions: [
          {
            kind: "run-command",
            label: "Run the install yourself",
            command: "npm install",
          },
        ],
      },
    });
  });
});

describe("CLI.PACKAGE_MANAGER_FAILED", () => {
  test("a manager that failed is a value carrying everything the caller needs", async () => {
    const { runner } = recorder({
      exitCode: 1,
      stderr:
        "ERR_PNPM_NO_MATCHING_VERSION  registry https://bot:s3cret@registry.acme.dev",
    });
    const cli = createTestCli({
      commands: {
        toy: installer((packages) =>
          packages.install({ packages: ["prisma@9"] }),
        ),
      },
      packageManager: "pnpm",
      packageManagerRunner: runner,
    });

    const { exitCode, envelope } = await cli.run(["toy", "--json"]);

    expect(exitCode).toBe(2);
    expect(envelope).toMatchObject({
      ok: false,
      error: {
        code: "CLI.PACKAGE_MANAGER_FAILED",
        summary: "Installing packages with pnpm failed.",
        why: "pnpm exited with code 1.",
        meta: {
          form: "install",
          manager: "pnpm",
          command: "pnpm add prisma@9",
          exitCode: 1,
          stderrTail:
            "ERR_PNPM_NO_MATCHING_VERSION  registry https://…@registry.acme.dev",
        },
        nextActions: [
          {
            kind: "run-command",
            label: "Run the install yourself",
            command: "pnpm add prisma@9",
          },
        ],
      },
    });
  });

  test("the run form names the package it could not run", async () => {
    const { runner } = recorder({ exitCode: 127, stderr: "not found" });
    const cli = createTestCli({
      commands: {
        toy: installer((packages) =>
          packages.run({ package: "skills", args: [] }),
        ),
      },
      packageManager: "bun",
      packageManagerRunner: runner,
    });

    const { envelope } = await cli.run(["toy", "--json"]);

    expect(envelope).toMatchObject({
      error: {
        summary: "Running skills with bun failed.",
        meta: { form: "run", manager: "bun", exitCode: 127 },
        nextActions: [
          {
            kind: "run-command",
            label: "Run the command yourself",
            command: "bunx skills",
          },
        ],
      },
    });
  });

  test("the manager gets the secret; every line the user sees is redacted, the remedy included", async () => {
    const secret = "https://bot:s3cret@registry.acme.dev/prisma.tgz";
    const redacted = "npm add https://…@registry.acme.dev/prisma.tgz";
    const { runs, runner } = recorder({ exitCode: 1, stderr: "" });
    const cli = createTestCli({
      commands: {
        toy: installer((packages) => packages.install({ packages: [secret] })),
      },
      packageManager: "npm",
      packageManagerRunner: runner,
    });

    const { events, envelope } = await cli.run(["toy", "--json"], {
      cwd: "/project",
    });

    expect(runs).toEqual([
      { file: "npm", args: ["add", secret], cwd: "/project" },
    ]);
    expect(events).toContainEqual({
      kind: "step-started",
      step: redacted,
    });
    expect(envelope).toMatchObject({
      error: {
        meta: { command: redacted },
        nextActions: [{ command: redacted }],
      },
    });
  });

  test("a host with no runner resolves the failure and steps nothing", async () => {
    const cli = createTestCli({
      commands: {
        toy: installer((packages) =>
          packages.install({ packages: ["prisma"] }),
        ),
      },
      packageManager: "npm",
    });

    const { exitCode, events, envelope } = await cli.run(["toy", "--json"]);

    expect(exitCode).toBe(2);
    expect(events).toEqual([]);
    expect(envelope).toMatchObject({
      error: {
        code: "CLI.PACKAGE_MANAGER_FAILED",
        why: "This host wires no package-manager runner, so nothing was run.",
        meta: {
          form: "install",
          manager: "npm",
          command: "npm add prisma",
          exitCode: 1,
          stderrTail: "",
          reason: "runner-unavailable",
        },
      },
    });
  });
});

describe("the two ways an operation does not resolve notOk", () => {
  test("a second operation while one is running is a caller bug, exit 1", async () => {
    const { runner } = recorder();
    const toy = defineCommand({
      help: { summary: "Installs twice at once" },
      installsPackages: true,
      handler: async (_args, ctx) => {
        const settled = await Promise.allSettled([
          ctx.packages.install({ packages: ["prisma"] }),
          ctx.packages.install({ packages: ["@prisma/client"] }),
        ]);
        const rejected = settled.find(
          (outcome) => outcome.status === "rejected",
        );
        if (rejected !== undefined) {
          throw rejected.reason;
        }
        return ok(
          ctx.present(
            { data: null },
            {
              human: () => [],
              stdout: () => [],
              json: () => null,
              next: () => [],
            },
          ),
        );
      },
    });
    const cli = createTestCli({
      commands: { toy },
      packageManager: "npm",
      packageManagerRunner: runner,
    });

    const { exitCode, envelope } = await cli.run(["toy", "--json"]);

    expect(exitCode).toBe(1);
    expect(envelope).toMatchObject({
      error: {
        code: "CLI.INTERNAL_ERROR",
        summary:
          "@prisma/cli-engine: ctx.packages runs one operation at a time, so two package managers can never write one project at once",
      },
    });
  });

  test("a cancelled operation settles the way Ctrl-C settles everywhere else", async () => {
    const controller = new AbortController();
    const runner: PackageManagerRunner = async () => {
      controller.abort();
      return { exitCode: 1, stderr: "killed" };
    };
    const cli = createTestCli({
      commands: {
        toy: installer((packages) =>
          packages.install({ packages: ["prisma"] }),
        ),
      },
      packageManager: "npm",
      packageManagerRunner: runner,
    });

    const { exitCode, envelope } = await cli.run(["toy", "--json"], {
      abort: controller.signal,
    });

    expect(exitCode).toBe(130);
    expect(envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.ABORTED" },
    });
  });

  test("an abort while detection is running announces nothing and runs nothing", async () => {
    const controller = new AbortController();
    const { runs, runner } = recorder();
    const toy = defineCommand({
      help: { summary: "Installs packages" },
      installsPackages: true,
      handler: async (_args, ctx) => {
        // install() returns to here suspended inside detection's first
        // await, so this abort lands after the check that precedes
        // detection and before anything is announced or spawned.
        const installing = ctx.packages.install({ packages: ["prisma"] });
        controller.abort();
        await installing;
        return ok(
          ctx.present(
            { data: null },
            {
              human: () => [],
              stdout: () => [],
              json: () => null,
              next: () => [],
            },
          ),
        );
      },
    });
    // No packageManager seed, so detection actually runs.
    const cli = createTestCli({
      commands: { toy },
      packageManagerRunner: runner,
    });

    const { exitCode, events, envelope } = await cli.run(["toy", "--json"], {
      abort: controller.signal,
    });

    expect(exitCode).toBe(130);
    expect(runs).toEqual([]);
    expect(events).toEqual([]);
    expect(envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.ABORTED" },
    });
  });

  test("an operation while a child owns the terminal is a caller bug", async () => {
    const { runs, runner } = recorder();
    const toy = defineCommand({
      help: { summary: "Installs mid-child" },
      installsPackages: true,
      maySpawn: true,
      handler: async (_args, ctx) => {
        const child = ctx.spawn({ command: "alchemy" });
        const failure = await ctx.packages
          .install({ packages: ["prisma"] })
          .then(
            () => "no error",
            (cause: unknown) => String(cause),
          );
        await child;
        return ok(
          ctx.present(
            { data: failure },
            {
              human: () => [],
              stdout: () => [],
              json: () => failure,
              next: () => [],
            },
          ),
        );
      },
    });
    const cli = createTestCli({
      commands: { toy },
      packageManager: "npm",
      packageManagerRunner: runner,
    });

    const result = await cli.run(["toy"]);

    expect(result.presented?.data).toContain(
      "called ctx.packages while a child owned the terminal",
    );
    expect(runs).toEqual([]);
  });

  test("a child spawned while an operation is running is a caller bug", async () => {
    const { runs, runner } = recorder();
    const toy = defineCommand({
      help: { summary: "Spawns mid-install" },
      installsPackages: true,
      maySpawn: true,
      handler: async (_args, ctx) => {
        const installing = ctx.packages.install({ packages: ["prisma"] });
        const failure = await ctx.spawn({ command: "alchemy" }).then(
          () => "no error",
          (cause: unknown) => String(cause),
        );
        await installing;
        return ok(
          ctx.present(
            { data: failure },
            {
              human: () => [],
              stdout: () => [],
              json: () => failure,
              next: () => [],
            },
          ),
        );
      },
    });
    const cli = createTestCli({
      commands: { toy },
      packageManager: "npm",
      packageManagerRunner: runner,
    });

    const result = await cli.run(["toy"]);

    expect(result.presented?.data).toContain(
      "called ctx.spawn while a package operation was still running",
    );
    expect(result.spawns).toEqual([]);
    expect(runs).toHaveLength(1);
  });

  test("the child sees the run's own signal", async () => {
    let sameSignal: boolean | undefined;
    let captured: AbortSignal | undefined;
    const runner: PackageManagerRunner = async ({ signal }) => {
      captured = signal;
      return { exitCode: 0, stderr: "" };
    };
    const toy = defineCommand({
      help: { summary: "Installs packages" },
      installsPackages: true,
      handler: async (_args, ctx) => {
        await ctx.packages.install({ packages: ["prisma"] });
        sameSignal = captured === ctx.signal;
        return ok(
          ctx.present(
            { data: null },
            {
              human: () => [],
              stdout: () => [],
              json: () => null,
              next: () => [],
            },
          ),
        );
      },
    });
    const cli = createTestCli({
      commands: { toy },
      packageManager: "npm",
      packageManagerRunner: runner,
    });

    await cli.run(["toy"]);

    expect(sameSignal).toBe(true);
  });
});
