/**
 * `postgres create --service` with a real npm and a real pnpm: the
 * packages install, prisma.config.ts is created and then edited, and the
 * project's own `prisma deploy` accepts it. No credentials and no management API: the
 * command changes only files, and the deploy stops at the sign-in, which
 * comes after the config file is checked.
 */
import { execFile } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";

import { CLI_BINARY, envelopeIn, type ResultEnvelope } from "./harness";

const execFileAsync = promisify(execFile);

const EXACT_VERSION = /^\d+\.\d+\.\d+/;

const roots: string[] = [];

/** An app that lists `prisma` and has installed nothing. The released version, because a release's pull request runs this before its own version is on npm. */
async function makeApp(files: Readonly<Record<string, string>>): Promise<{
  dir: string;
  run: (file: string, args: readonly string[]) => Promise<ResultEnvelope>;
}> {
  const root = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "prisma-e2e-create-service-")),
  );
  roots.push(root);
  const dir = path.join(root, "shop");
  await mkdir(path.join(dir, ".git"), { recursive: true });
  const manifest = {
    name: "shop",
    type: "module",
    scripts: { start: "node server.js" },
    devDependencies: { prisma: "latest" },
  };
  await writeFile(
    path.join(dir, "package.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
  await writeFile(path.join(dir, "server.js"), "");
  await Promise.all(
    Object.entries(files).map(([name, text]) =>
      writeFile(path.join(dir, name), text),
    ),
  );
  const run = async (file: string, args: readonly string[]) => {
    const { stdout } = await execFileAsync(file, [...args, "--json"], {
      cwd: dir,
      env: {
        PATH: process.env.PATH,
        TMPDIR: process.env.TMPDIR,
        HOME: root,
        USERPROFILE: root,
        PRISMA_DISABLE_TELEMETRY: "1",
        PRISMA_SKILLS_CHECK: "0",
        NO_UPDATE_NOTIFIER: "1",
        CI: "1",
      },
      timeout: 150_000,
    }).catch((failure: { stdout: string }) => failure);
    return envelopeIn(stdout) as ResultEnvelope;
  };
  return { dir, run };
}

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

describe("postgres create --service with a real package manager", () => {
  it.each<{
    manager: string;
    files: Readonly<Record<string, string>>;
    composerRange: unknown;
  }>([
    { manager: "npm", files: {}, composerRange: undefined },
    {
      manager: "pnpm",
      files: { "pnpm-lock.yaml": "lockfileVersion: '9.0'\n" },
      composerRange: expect.stringMatching(EXACT_VERSION),
    },
  ])("writes a file that the project's own prisma deploy accepts: $manager", async ({
    files,
    composerRange,
  }) => {
    const { dir, run } = await makeApp(files);

    const created = await run(process.execPath, [
      CLI_BINARY,
      "postgres",
      "create",
      "app-db",
      "--service",
      "web",
    ]);
    expect(created.error).toBeUndefined();
    expect(created.result).toMatchObject({
      target: "config",
      database: { address: "shop.appDb" },
    });

    const manifest = JSON.parse(
      await readFile(path.join(dir, "package.json"), "utf8"),
    ) as { devDependencies: Record<string, string> };
    expect(manifest.devDependencies["@prisma/composer-prisma-cloud"]).toEqual(
      composerRange,
    );

    const second = await run(process.execPath, [
      CLI_BINARY,
      "postgres",
      "create",
      "orders",
      "--service",
      "web",
      "--variable",
      "ORDERS_URL",
    ]);
    expect(second.error).toBeUndefined();
    expect(second.result).toMatchObject({
      database: { address: "shop.orders" },
      filesWritten: ["prisma.config.ts"],
    });

    const deployed = await run(path.join(dir, "node_modules/.bin/prisma"), [
      "deploy",
    ]);
    expect(deployed.error?.code).toBe("CLI.CREDENTIALS_REQUIRED");
  });
});
