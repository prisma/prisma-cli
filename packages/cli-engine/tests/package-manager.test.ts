/**
 * D1: the engine's own package-manager detection and the single table
 * that spells every command line it will run. Detection runs against
 * real temporary directories, one case per precedence step, so a
 * behavior change in package-manager-detector is caught here.
 */
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, parse } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  installCommands,
  isExactSpecifier,
  type PackageManagerCommand,
  type PackageManagerId,
  resolvePackageManager,
  runCommand,
} from "../src/package-manager";

const CHILD_PROCESS_IMPORT = /["'](?:node:)?child_process["']/;

function invokedBy(manager: string): Record<string, string> {
  return {
    npm_config_user_agent: `${manager}/9.7.0 npm/? node/v24.0.0 darwin arm64`,
  };
}

describe("resolvePackageManager", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "engine-pm-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  test("the caller's override beats the host and the project", async () => {
    await writeFile(join(dir, "pnpm-lock.yaml"), "");

    expect(
      await resolvePackageManager({
        cwd: dir,
        env: {},
        override: "bun",
        host: "yarn",
      }),
    ).toBe("bun");
  });

  test("the host's choice beats the project", async () => {
    await writeFile(join(dir, "pnpm-lock.yaml"), "");

    expect(
      await resolvePackageManager({ cwd: dir, env: {}, host: "yarn" }),
    ).toBe("yarn");
  });

  test("a lockfile in cwd names the manager", async () => {
    await writeFile(join(dir, "pnpm-lock.yaml"), "");

    expect(await resolvePackageManager({ cwd: dir, env: {} })).toBe("pnpm");
  });

  test("a lockfile in an ancestor directory names the manager", async () => {
    await writeFile(join(dir, "pnpm-lock.yaml"), "");
    const child = join(dir, "packages", "app");
    await mkdir(child, { recursive: true });

    expect(
      await resolvePackageManager({ cwd: child, env: invokedBy("yarn") }),
    ).toBe("pnpm");
  });

  test("a packageManager field beats a lockfile in the same directory", async () => {
    await writeFile(join(dir, "pnpm-lock.yaml"), "");
    await writeFile(
      join(dir, "package.json"),
      JSON.stringify({ packageManager: "bun@1.2.0" }),
    );

    expect(await resolvePackageManager({ cwd: dir, env: {} })).toBe("bun");
  });

  // The detector walks parents with no project boundary, so a temp
  // directory answers for whatever lockfile sits above it on the
  // machine running this. The filesystem root has no parent to walk and
  // the walk stops one level below it, so it holds nothing at all.
  test("the invoking manager's user agent is used when the directory has no project", async () => {
    expect(
      await resolvePackageManager({
        cwd: parse(dir).root,
        env: invokedBy("pnpm"),
      }),
    ).toBe("pnpm");
  });

  test("an unrecognized user agent is ignored", async () => {
    expect(
      await resolvePackageManager({
        cwd: parse(dir).root,
        env: invokedBy("vlt"),
      }),
    ).toBe("npm");
  });

  test("npm is the answer when nothing matches", async () => {
    expect(await resolvePackageManager({ cwd: parse(dir).root, env: {} })).toBe(
      "npm",
    );
  });
});

const PACKAGES = ["prisma@latest", "@prisma/client"];

interface SpellingCase extends PackageManagerCommand {
  readonly manager: PackageManagerId;
}

describe("installCommands", () => {
  test.each<SpellingCase>([
    {
      manager: "npm",
      file: "npm",
      args: ["add", "prisma@latest", "@prisma/client"],
      line: "npm add prisma@latest @prisma/client",
    },
    {
      manager: "pnpm",
      file: "pnpm",
      args: ["add", "prisma@latest", "@prisma/client"],
      line: "pnpm add prisma@latest @prisma/client",
    },
    {
      manager: "yarn",
      file: "yarn",
      args: ["add", "prisma@latest", "@prisma/client"],
      line: "yarn add prisma@latest @prisma/client",
    },
    {
      manager: "bun",
      file: "bun",
      args: ["add", "prisma@latest", "@prisma/client"],
      line: "bun add prisma@latest @prisma/client",
    },
    {
      manager: "deno",
      file: "deno",
      args: ["add", "npm:prisma@latest", "npm:@prisma/client"],
      line: "deno add npm:prisma@latest npm:@prisma/client",
    },
  ])("$manager adds dependencies", ({ manager, ...expected }) => {
    expect(installCommands(manager, { packages: PACKAGES })).toEqual([
      expected,
    ]);
  });

  test.each<SpellingCase>([
    {
      manager: "npm",
      file: "npm",
      args: ["add", "-D", "prisma@latest", "@prisma/client"],
      line: "npm add -D prisma@latest @prisma/client",
    },
    {
      manager: "pnpm",
      file: "pnpm",
      args: ["add", "-D", "prisma@latest", "@prisma/client"],
      line: "pnpm add -D prisma@latest @prisma/client",
    },
    {
      manager: "yarn",
      file: "yarn",
      args: ["add", "-D", "prisma@latest", "@prisma/client"],
      line: "yarn add -D prisma@latest @prisma/client",
    },
    {
      manager: "bun",
      file: "bun",
      args: ["add", "-D", "prisma@latest", "@prisma/client"],
      line: "bun add -D prisma@latest @prisma/client",
    },
    {
      manager: "deno",
      file: "deno",
      args: ["add", "--dev", "npm:prisma@latest", "npm:@prisma/client"],
      line: "deno add --dev npm:prisma@latest npm:@prisma/client",
    },
  ])("$manager adds dev dependencies", ({ manager, ...expected }) => {
    expect(installCommands(manager, { packages: PACKAGES, dev: true })).toEqual(
      [expected],
    );
  });
});

describe("isExactSpecifier", () => {
  test.each([
    "is-number@6.0.0",
    "@prisma/cli-engine@0.10.4",
    "@prisma/orm-postgres@8.0.0-rc.25",
    "ms@3.0.0-beta.2",
    "pkg@1.0.0+build.5",
    "pkg@1.0.0-alpha-1.0+sha.abc-1",
    "pkg@0.0.0",
    "Legacy_Name@1.2.3",
  ])("%s names one exact version", (specifier) => {
    expect(isExactSpecifier(specifier)).toBe(true);
  });

  test.each([
    "prisma",
    "@prisma/client",
    "prisma@latest",
    "debug@^4.0.0",
    "debug@~4.0.0",
    "debug@>=4.0.0",
    "debug@4",
    "debug@4.0",
    "debug@4.x",
    "debug@4.0.0 - 5.0.0",
    "debug@4.0.0 || 5.0.0",
    "debug@v4.0.0",
    "debug@=4.0.0",
    "debug@01.0.0",
    "debug@1.0.0-01",
    "debug@1.0.0-",
    "debug@1.0.0+",
    "debug@",
    "@1.0.0",
    "@scope@1.0.0",
    "@scope/@1.0.0",
    "alias@npm:debug@4.0.0",
    "npm:debug@4.0.0",
    "github:acme/pkg@1.0.0",
    "git+https://github.com/acme/pkg.git#1.0.0",
    "file:../pkg@1.0.0",
    "https://registry.acme.dev/pkg-1.0.0.tgz",
    "acme/pkg@1.0.0",
  ])("%s is not exact", (specifier) => {
    expect(isExactSpecifier(specifier)).toBe(false);
  });
});

describe("installing exact versions saves them exactly", () => {
  const EXACT = ["is-number@6.0.0", "@prisma/orm-postgres@8.0.0-rc.25"];
  const MIXED = [
    "prisma@latest",
    "is-number@6.0.0",
    "debug@^4.0.0",
    "ms@3.0.0-beta.2",
  ];

  test("npm: all exact is one add with --save-exact", () => {
    expect(installCommands("npm", { packages: EXACT })).toEqual([
      {
        file: "npm",
        args: ["add", "--save-exact", ...EXACT],
        line: "npm add --save-exact is-number@6.0.0 @prisma/orm-postgres@8.0.0-rc.25",
      },
    ]);
  });

  test("npm: dev, all exact, keeps -D before --save-exact", () => {
    expect(
      installCommands("npm", { packages: EXACT, dev: true }).map(
        (command) => command.line,
      ),
    ).toEqual([
      "npm add -D --save-exact is-number@6.0.0 @prisma/orm-postgres@8.0.0-rc.25",
    ]);
  });

  test("npm: mixed runs the request unchanged, then pins the exact ones, because --save-exact would pin the ranges and tags too", () => {
    expect(
      installCommands("npm", { packages: MIXED }).map(
        (command) => command.args,
      ),
    ).toEqual([
      ["add", ...MIXED],
      ["add", "--save-exact", "is-number@6.0.0", "ms@3.0.0-beta.2"],
    ]);
  });

  test("npm: for a package named twice, only the specifier that came last is pinned, because the plain add keeps that one", () => {
    expect(
      installCommands("npm", {
        packages: ["is-number@6.0.0", "is-number@^7.0.0", "ms@3.0.0-beta.2"],
      }).map((command) => command.args),
    ).toEqual([
      ["add", "is-number@6.0.0", "is-number@^7.0.0", "ms@3.0.0-beta.2"],
      ["add", "--save-exact", "ms@3.0.0-beta.2"],
    ]);
    expect(
      installCommands("npm", {
        packages: ["is-number@6.0.0", "is-number@^7.0.0"],
      }).map((command) => command.args),
    ).toEqual([["add", "is-number@6.0.0", "is-number@^7.0.0"]]);
    expect(
      installCommands("npm", {
        packages: ["is-number@^7.0.0", "is-number@6.0.0"],
      }).map((command) => command.args),
    ).toEqual([
      ["add", "is-number@^7.0.0", "is-number@6.0.0"],
      ["add", "--save-exact", "is-number@6.0.0"],
    ]);
  });

  test("npm: dev, mixed, puts -D on both adds", () => {
    expect(
      installCommands("npm", { packages: MIXED, dev: true }).map(
        (command) => command.line,
      ),
    ).toEqual([
      "npm add -D prisma@latest is-number@6.0.0 'debug@^4.0.0' ms@3.0.0-beta.2",
      "npm add -D --save-exact is-number@6.0.0 ms@3.0.0-beta.2",
    ]);
  });

  test.each<[PackageManagerId, string]>([
    ["pnpm", "-D"],
    ["yarn", "-D"],
    ["bun", "-D"],
  ])("%s already saves an exact version exactly, so all-exact and mixed requests are one unchanged add", (manager, devFlag) => {
    const args = (packages: readonly string[], dev: boolean) =>
      installCommands(manager, { packages, dev }).map(
        (command) => command.args,
      );

    expect(args(EXACT, false)).toEqual([["add", ...EXACT]]);
    expect(args(MIXED, false)).toEqual([["add", ...MIXED]]);
    expect(args(MIXED, true)).toEqual([["add", devFlag, ...MIXED]]);
  });

  test("deno already saves an exact version exactly, so all-exact and mixed requests are one unchanged add", () => {
    const args = (packages: readonly string[], dev: boolean) =>
      installCommands("deno", { packages, dev }).map((command) => command.args);
    const prefixed = (packages: readonly string[]) =>
      packages.map((specifier) => `npm:${specifier}`);

    expect(args(EXACT, false)).toEqual([["add", ...prefixed(EXACT)]]);
    expect(args(MIXED, false)).toEqual([["add", ...prefixed(MIXED)]]);
    expect(args(MIXED, true)).toEqual([["add", "--dev", ...prefixed(MIXED)]]);
  });
});

describe("runCommand", () => {
  test.each<SpellingCase>([
    {
      manager: "npm",
      file: "npx",
      args: ["skills@latest", "add", "-y"],
      line: "npx skills@latest add -y",
    },
    {
      manager: "pnpm",
      file: "pnpm",
      args: ["dlx", "skills@latest", "add", "-y"],
      line: "pnpm dlx skills@latest add -y",
    },
    {
      manager: "yarn",
      file: "yarn",
      args: ["dlx", "skills@latest", "add", "-y"],
      line: "yarn dlx skills@latest add -y",
    },
    {
      manager: "bun",
      file: "bunx",
      args: ["skills@latest", "add", "-y"],
      line: "bunx skills@latest add -y",
    },
    {
      manager: "deno",
      file: "deno",
      args: ["run", "-A", "npm:skills@latest", "add", "-y"],
      line: "deno run -A npm:skills@latest add -y",
    },
  ])("$manager runs a package once", ({ manager, ...expected }) => {
    expect(
      runCommand(manager, { package: "skills@latest", args: ["add", "-y"] }),
    ).toEqual(expected);
  });

  test("omitted args spell the bare runner invocation", () => {
    expect(runCommand("pnpm", { package: "skills" })).toEqual({
      file: "pnpm",
      args: ["dlx", "skills"],
      line: "pnpm dlx skills",
    });
  });
});

describe("the line a user is told to run by hand", () => {
  test("an argument a shell would have re-read is quoted", () => {
    expect(
      installCommands("npm", {
        packages: ["prisma@>=1 <2", "file:../pkg;rm -rf /", "$HOME/pkg.tgz"],
      }),
    ).toEqual<PackageManagerCommand[]>([
      {
        file: "npm",
        args: ["add", "prisma@>=1 <2", "file:../pkg;rm -rf /", "$HOME/pkg.tgz"],
        line: "npm add 'prisma@>=1 <2' 'file:../pkg;rm -rf /' '$HOME/pkg.tgz'",
      },
    ]);
  });

  test("a single quote in an argument leaves the quoting and re-enters it", () => {
    expect(runCommand("bun", { package: "it's", args: [""] }).line).toBe(
      "bunx 'it'\\''s' ''",
    );
  });
});

test("no engine source can spawn: child_process is absent from its imports", async () => {
  const src = fileURLToPath(new URL("../src", import.meta.url));
  const entries = await readdir(src, { recursive: true });
  const sources = await Promise.all(
    entries
      .filter((entry) => entry.endsWith(".ts"))
      .map(async (entry) => ({
        entry,
        text: await readFile(join(src, entry), "utf8"),
      })),
  );

  expect(
    sources
      .filter(({ text }) => CHILD_PROCESS_IMPORT.test(text))
      .map(({ entry }) => entry),
  ).toEqual([]);
});
