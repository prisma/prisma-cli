// biome-ignore-all lint/performance/noAwaitInLoops: parent checks and file writes must finish in order.
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { lstat, mkdir, open, readFile, rename, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineCommand, flag, noDataLines } from "@prisma/cli-engine";
import { CliStructuredError, notOk, ok } from "@prisma/cli-engine/protocol";
import { Result } from "better-result";
import {
  applyEdits,
  modify,
  type ParseError,
  parse as parseJson,
} from "jsonc-parser";
import { parse as parseToml } from "smol-toml";
import type { AgentName } from "../../lib/skills/allowlist";
import { resolveSkillsAnchor } from "../../lib/skills/anchor";
import { readSkillStamp } from "../../lib/skills/frontmatter";
import { readSkillTargets, type SkillSource } from "../../lib/skills/status";
import { writeCopies } from "../../lib/skills/sync";

const DEFAULT_MCP_URL = "https://mcp.prisma.io/mcp";
const ENROLLMENT_SKILL = "prisma-agent-enrollment";
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

const CLIENTS = {
  codex: { config: ".codex/config.toml", skillAgent: "agents" },
  claude: { config: ".mcp.json", skillAgent: "claude" },
  pi: { config: ".pi/mcp.json", skillAgent: "agents" },
  cursor: { config: ".cursor/mcp.json", skillAgent: "cursor" },
} as const satisfies Record<
  string,
  { readonly config: string; readonly skillAgent: AgentName }
>;

type ClientName = keyof typeof CLIENTS;

function validateEndpointUrl(raw: string): Result<string, CliStructuredError> {
  return Result.gen(function* () {
    const url = yield* Result.try({
      try: () => new URL(raw),
      catch: () => invalidUrlError(),
    });
    const allowedProtocol =
      url.protocol === "https:" ||
      (url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname));
    if (
      !allowedProtocol ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    ) {
      return Result.err(invalidUrlError());
    }
    return Result.ok(url.href);
  });
}

function invalidUrlError(): CliStructuredError {
  return new CliStructuredError(
    "CLI.INVALID_ARGUMENTS",
    "--url must be an HTTPS MCP URL (or http://localhost for local development) without credentials, query parameters, or a fragment.",
  );
}

async function isPrismaCliRepoRoot(dir: string): Promise<boolean> {
  if (!existsSync(path.join(dir, "pnpm-workspace.yaml"))) return false;
  const manifest = await readFile(path.join(dir, "package.json"), "utf8").catch(
    () => null,
  );
  if (manifest === null) return false;
  try {
    return (JSON.parse(manifest) as { name?: unknown }).name === "prisma-cli";
  } catch {
    return false;
  }
}

async function findBundledSkillDir(skillName: string): Promise<string | null> {
  const startDir = path.dirname(fileURLToPath(import.meta.url));
  for (let current = startDir; ; current = path.dirname(current)) {
    const candidate = path.join(current, "skills", skillName);
    if (
      existsSync(path.join(candidate, "SKILL.md")) &&
      (await isPrismaCliRepoRoot(current))
    ) {
      return candidate;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
  }
  const staged = path.resolve(startDir, "../skills", skillName);
  return existsSync(path.join(staged, "SKILL.md")) ? staged : null;
}

/**
 * Resolves the bundled enrollment skill directory on disk.
 * Inside the prisma-cli monorepo, prefers the tracked root `skills/` tree so
 * local edits are never shadowed by an older staged copy from `pnpm pack`.
 * Outside the monorepo, reads the sibling `skills/` staged into the tarball.
 */
async function resolveBundledSkillSource(
  skillName: string,
): Promise<Result<SkillSource, CliStructuredError>> {
  const skillDir = await findBundledSkillDir(skillName);
  if (skillDir === null) {
    return Result.err(
      new CliStructuredError(
        "CLI.AGENT_INSTALL_IO",
        `Could not locate the packaged ${skillName} skill. Reinstall the Prisma CLI and rerun agent install.`,
      ),
    );
  }

  const stamp = await readSkillStamp(path.join(skillDir, "SKILL.md"));
  if (!stamp?.library || !stamp.libraryVersion) {
    return Result.err(
      new CliStructuredError(
        "CLI.AGENT_INSTALL_IO",
        `The packaged ${skillName} skill is missing version metadata. Reinstall the Prisma CLI and rerun agent install.`,
      ),
    );
  }

  return Result.ok({
    skill: skillName,
    library: stamp.library,
    version: stamp.libraryVersion,
    dir: skillDir,
  });
}

/** Reads only regular project files, including their parent directories. */
async function readInstallTarget(projectRoot: string, relative: string) {
  return Result.tryPromise({
    try: async () => {
      const parts = relative.split("/");
      for (let i = 1; i <= parts.length; i++) {
        const target = path.join(projectRoot, ...parts.slice(0, i));
        const info = await lstat(target).catch(
          (error: NodeJS.ErrnoException) => {
            if (error.code === "ENOENT") return null;
            throw error;
          },
        );
        if (info?.isSymbolicLink())
          throw new CliStructuredError(
            "CLI.AGENT_INSTALL_CONFLICT",
            `${relative} contains a symbolic link. Choose a project-local file before installing.`,
          );
        if (!info) return null;
      }
      return await readFile(path.join(projectRoot, ...parts), "utf8");
    },
    catch: (error) =>
      error instanceof CliStructuredError
        ? error
        : new CliStructuredError(
            "CLI.AGENT_INSTALL_IO",
            `Could not read ${relative}. Check its permissions and rerun agent install.`,
          ),
  });
}

function parseMcpConfiguration(
  client: ClientName,
  original: string | null,
  file: string,
) {
  return Result.try({
    try: () => {
      const errors: ParseError[] = [];
      let document: unknown = {};
      if (original)
        document =
          client === "codex"
            ? parseToml(original)
            : parseJson(original, errors);
      if (
        errors.length ||
        !document ||
        typeof document !== "object" ||
        Array.isArray(document)
      )
        throw new TypeError("Invalid MCP configuration");
      const key = client === "codex" ? "mcp_servers" : "mcpServers";
      const servers = (document as Record<string, unknown>)[key];
      if (servers === undefined) return undefined;
      if (!servers || typeof servers !== "object" || Array.isArray(servers))
        throw new TypeError("Invalid MCP servers");
      return (servers as Record<string, unknown>).prisma;
    },
    catch: () =>
      new CliStructuredError(
        "CLI.AGENT_INSTALL_CONFIG",
        `Could not parse ${file}. Fix the configuration and rerun agent install.`,
      ),
  });
}

function matchesMcpConnection(
  existing: unknown,
  expected: Record<string, unknown>,
): boolean {
  if (!existing || typeof existing !== "object" || Array.isArray(existing))
    return false;
  const server = existing as Record<string, unknown>;
  return (
    Object.keys(server).every((field) => field in expected) &&
    Object.entries(expected).every(([field, value]) => server[field] === value)
  );
}

interface ConfigChange {
  readonly file: string;
  readonly original: string | null;
  readonly content: string;
}

function extendMcpConfiguration(
  client: ClientName,
  original: string | null,
  url: string,
  expected: Record<string, unknown>,
): string {
  if (client === "codex") {
    return `${original ?? ""}\n[mcp_servers.prisma]\nurl = ${JSON.stringify(url)}\n`;
  }
  const originalText = original ?? "{}\n";
  return applyEdits(
    originalText,
    modify(originalText, ["mcpServers", "prisma"], expected, {
      formattingOptions: {
        insertSpaces: true,
        tabSize: 2,
        eol: "\n",
      },
    }),
  );
}

function prepareMcpConfiguration(
  projectRoot: string,
  client: ClientName,
  url: string,
): Promise<Result<ConfigChange[], CliStructuredError>> {
  return Result.gen(async function* () {
    const { config } = CLIENTS[client];
    const original = yield* Result.await(
      readInstallTarget(projectRoot, config),
    );
    const existing = yield* parseMcpConfiguration(client, original, config);
    const expected = client === "claude" ? { type: "http", url } : { url };
    if (existing !== undefined) {
      if (!matchesMcpConnection(existing, expected))
        return Result.err(
          new CliStructuredError(
            "CLI.AGENT_INSTALL_CONFLICT",
            `The Prisma connection in ${config} differs from this installation. Review it before rerunning agent install.`,
          ),
        );
      return Result.ok<ConfigChange[]>([]);
    }
    const content = extendMcpConfiguration(client, original, url, expected);
    const proposed = parseMcpConfiguration(client, content, config);
    if (proposed.isErr() || !matchesMcpConnection(proposed.value, expected))
      return Result.err(
        new CliStructuredError(
          "CLI.AGENT_INSTALL_CONFIG",
          client === "codex"
            ? `Could not extend ${config} safely. Convert inline MCP tables to normal TOML tables and rerun agent install.`
            : `Could not extend ${config} safely. Remove duplicate mcpServers entries or fix the configuration and rerun agent install.`,
        ),
      );
    return Result.ok([{ file: config, original, content }]);
  });
}

function installIoError(): CliStructuredError {
  return new CliStructuredError(
    "CLI.AGENT_INSTALL_IO",
    "Could not finish installing the agent connection. Check project permissions and rerun agent install.",
  );
}

function assertTargetUnchanged(
  projectRoot: string,
  change: ConfigChange,
): Promise<Result<void, CliStructuredError>> {
  return Result.gen(async function* () {
    const current = yield* Result.await(
      readInstallTarget(projectRoot, change.file),
    );
    if (current !== change.original) {
      return Result.err(
        new CliStructuredError(
          "CLI.AGENT_INSTALL_CONFLICT",
          `${change.file} changed while agent install was running. Rerun agent install to merge your edits safely.`,
        ),
      );
    }
    return Result.ok(undefined);
  });
}

function writeConfigChange(
  projectRoot: string,
  change: ConfigChange,
): Promise<Result<void, CliStructuredError>> {
  return Result.gen(async function* () {
    const target = path.join(projectRoot, ...change.file.split("/"));
    yield* Result.await(
      Result.tryPromise({
        try: () => mkdir(path.dirname(target), { recursive: true }),
        catch: installIoError,
      }),
    );
    yield* Result.await(assertTargetUnchanged(projectRoot, change));
    const info = yield* Result.await(
      Result.tryPromise({
        try: () =>
          lstat(target).catch((error: NodeJS.ErrnoException) => {
            if (error.code === "ENOENT") return null;
            throw error;
          }),
        catch: installIoError,
      }),
    );
    const temporary = `${target}.${randomUUID()}.tmp`;
    try {
      yield* Result.await(
        Result.tryPromise({
          try: async () => {
            await using file = await open(temporary, "wx", info?.mode ?? 0o644);
            await file.writeFile(change.content, "utf8");
            if (info) await file.chmod(info.mode);
            await file.sync();
            await file.close();
          },
          catch: installIoError,
        }),
      );
      yield* Result.await(assertTargetUnchanged(projectRoot, change));
      yield* Result.await(
        Result.tryPromise({
          try: () => rename(temporary, target),
          catch: installIoError,
        }),
      );
      return Result.ok(undefined);
    } finally {
      await rm(temporary, { force: true }).catch(() => {});
    }
  });
}

export const agentInstallCommand = defineCommand({
  help: {
    summary:
      "Install the Prisma MCP connection and enrollment skill in this project",
    description:
      "Run this before connecting your AI agent to Prisma. Your MCP client handles sign-in and stores the credential. The command preserves other MCP servers, refuses conflicting Prisma configuration, and installs the enrollment skill through the shared skills layout. Restart your client after installation, then ask it to connect to Prisma.",
    examples: ["agent install", "agent install --client codex"],
  },
  args: {
    flags: {
      client: flag.enum({
        brief: "Configure one MCP client, or all supported clients",
        values: ["all", "codex", "claude", "pi", "cursor"],
        default: "all",
      }),
      url: flag.string({
        brief: "Use another HTTPS MCP endpoint, such as a preview server",
        default: DEFAULT_MCP_URL,
      }),
    },
  },
  handler: async (args, ctx) => {
    const endpoint = validateEndpointUrl(args.flags.url ?? DEFAULT_MCP_URL);
    if (endpoint.isErr()) return notOk(endpoint.error);
    const url = endpoint.value;

    const clients: ClientName[] =
      args.flags.client === "all" || !args.flags.client
        ? (Object.keys(CLIENTS) as ClientName[])
        : [args.flags.client];

    const skillSource = await resolveBundledSkillSource(ENROLLMENT_SKILL);
    if (skillSource.isErr()) return notOk(skillSource.error);

    const anchor = await resolveSkillsAnchor(ctx.cwd);
    const projectRoot = anchor.dir;

    const configChanges: ConfigChange[] = [];
    const preparedConfigs = await Promise.all(
      clients.map((client) =>
        prepareMcpConfiguration(projectRoot, client, url),
      ),
    );
    for (const result of preparedConfigs) {
      if (result.isErr()) return notOk(result.error);
      configChanges.push(...result.value);
    }

    const skillAgents = [
      ...new Set(clients.map((client) => CLIENTS[client].skillAgent)),
    ];
    const skillStatus = await readSkillTargets(
      projectRoot,
      skillAgents,
      skillSource.value,
    );
    const unmanaged = skillStatus.targets.find(
      (target) => target.state === "unmanaged",
    );
    if (unmanaged) {
      return notOk(
        new CliStructuredError(
          "CLI.AGENT_INSTALL_CONFLICT",
          `${unmanaged.dir}/${ENROLLMENT_SKILL}/SKILL.md is not a Prisma-managed skill or is reached through a symbolic link. Move it before rerunning agent install.`,
        ),
      );
    }
    const skillTargetsToWrite = skillStatus.targets.filter(
      (target) => target.state === "stale" || target.state === "absent",
    );

    const written = await Result.gen(async function* () {
      for (const change of configChanges) {
        yield* Result.await(writeConfigChange(projectRoot, change));
      }
      const skillDirs =
        skillTargetsToWrite.length > 0
          ? yield* Result.await(
              Result.tryPromise({
                try: () =>
                  writeCopies(skillSource.value.dir, skillTargetsToWrite),
                catch: installIoError,
              }),
            )
          : [];
      return Result.ok(skillDirs);
    });
    if (written.isErr()) return notOk(written.error);

    const changedFiles = [
      ...configChanges.map((change) => change.file),
      ...written.value.map((dir) => `${dir}/${ENROLLMENT_SKILL}/SKILL.md`),
    ];
    const data = {
      projectRoot,
      url,
      clients,
      changedFiles,
    };
    return ok(
      ctx.present(
        { data },
        {
          json: () => data,
          stdout: noDataLines(
            "agent install writes MCP configuration and skill files into the project; the card reports the outcome, and --json exposes changed file paths.",
          ),
          human: () => [
            {
              kind: "summary",
              status: "ok",
              text: changedFiles.length
                ? "Installed the Prisma agent connection."
                : "The Prisma agent connection is already installed.",
            },
            {
              kind: "fields",
              rows: [
                { label: "clients", value: clients.join(", ") },
                { label: "MCP", value: url },
              ],
            },
          ],
          next: () => [
            {
              kind: "user-choice",
              label:
                "Restart your MCP client, then ask your agent to connect to Prisma and finish signing in.",
            },
          ],
        },
      ),
    );
  },
});
