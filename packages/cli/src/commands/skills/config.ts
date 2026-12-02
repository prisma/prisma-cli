import path from "node:path";
import {
  defineConfigSection,
  type LoadedConfig,
  type LoadedConfigFile,
  loadConfig,
  resolveSectionOverChain,
} from "@prisma/cli-engine";
import type { Diagnostic } from "@prisma/cli-engine/protocol";
import { CliStructuredError } from "@prisma/cli-engine/protocol";
import { Result, TaggedError } from "better-result";
import {
  type AgentName,
  DEFAULT_AGENTS,
  isKnownAgent,
  KNOWN_AGENTS,
} from "../../lib/skills/allowlist";
import {
  resolveSkillsAnchor,
  type SkillsAnchor,
} from "../../lib/skills/anchor";
import { getCliVersion } from "../../lib/version";

export interface SkillsConfig {
  /** Whether other commands may report out-of-date agent skills.
   *  `skills: { check: false }` in prisma.config.ts silences it for
   *  everyone working in the project. */
  readonly check: boolean;
  /** The agent harnesses whose skill directories sync writes and list
   *  reports. Absent means every known agent. */
  readonly agents: readonly AgentName[];
  /** Whether the config spells out `skills.agents` itself, as opposed
   *  to `agents` holding the default set. Init uses this to tell "the
   *  scaffold is already in place" from "the file exists but says
   *  nothing about agents". */
  readonly agentsConfigured: boolean;
}

const DEFAULT: SkillsConfig = {
  check: true,
  agents: DEFAULT_AGENTS,
  agentsConfigured: false,
};

export const SKILLS_CONFIG_SECTION_NAME = "skills";

function invalidSection(value: unknown): Diagnostic {
  return {
    code: "SKILLS.CONFIG_INVALID",
    severity: "error",
    summary: `The 'skills' config section must be an object, and is ${describe(value)}.`,
    nextActions: [
      {
        kind: "user-choice",
        label: "Write skills: { check: false } to silence the skills check.",
      },
    ],
  };
}

function invalidCheck(value: unknown): Diagnostic {
  return {
    code: "SKILLS.CONFIG_INVALID",
    severity: "error",
    summary: `skills.check must be true or false, and is ${describe(value)}.`,
    nextActions: [
      {
        kind: "user-choice",
        label: "Set skills.check to true or false, or remove it.",
      },
    ],
  };
}

function invalidAgents(value: unknown): Diagnostic {
  return {
    code: "SKILLS.CONFIG_INVALID",
    severity: "error",
    summary: `skills.agents must be an array of agent names, and is ${describe(value)}.`,
    nextActions: [
      {
        kind: "user-choice",
        label: `List the agents to install skills for (${KNOWN_AGENTS.join(", ")}), or remove skills.agents to install for all of them.`,
      },
    ],
  };
}

function unknownAgent(name: string): Diagnostic {
  return {
    code: "SKILLS.CONFIG_INVALID",
    severity: "error",
    summary: `skills.agents names '${name}', which this CLI does not know. The known agents are ${KNOWN_AGENTS.join(", ")}.`,
    nextActions: [
      {
        kind: "user-choice",
        label: `Remove '${name}' from skills.agents, or update the CLI if a newer version knows it.`,
      },
    ],
  };
}

function describe(value: unknown): string {
  return value === null ? "null" : typeof value;
}

function validateAgents(
  raw: unknown,
):
  | { ok: true; agents: readonly AgentName[] }
  | { ok: false; diagnostic: Diagnostic } {
  if (raw === undefined) {
    return { ok: true, agents: DEFAULT_AGENTS };
  }
  if (!Array.isArray(raw)) {
    return { ok: false, diagnostic: invalidAgents(raw) };
  }
  const agents: AgentName[] = [];
  for (const entry of raw) {
    if (typeof entry !== "string" || !isKnownAgent(entry)) {
      return {
        ok: false,
        diagnostic:
          typeof entry === "string"
            ? unknownAgent(entry)
            : invalidAgents(entry),
      };
    }
    if (!agents.includes(entry)) {
      agents.push(entry);
    }
  }
  return { ok: true, agents };
}

/** Runtime.loadConfig's shape: cwd and CLI version already bound. */
export type ProjectConfigLoader = (
  configPath?: string,
) => Promise<LoadedConfig>;

/** The disk loader bound the way the bin's Runtime binds it, for
 *  callers with no Runtime in scope (the post-login tip). */
export function projectConfigLoader(cwd: string): ProjectConfigLoader {
  return (configPath) => loadConfig(cwd, configPath, getCliVersion());
}

/** A config chain whose skills settings cannot be used: a broken file
 *  on the chain, or a `skills` section that cannot be read or fails
 *  validation. Carries the error the engine gives for the same chain. */
export class SkillsConfigUnusableError extends TaggedError(
  "SkillsConfigUnusableError",
)<{
  message: string;
  error: CliStructuredError;
  diagnostics: readonly Diagnostic[];
}>() {
  constructor(error: CliStructuredError, diagnostics: readonly Diagnostic[]) {
    super({ message: error.message, error, diagnostics });
  }
}

export interface LoadedSkillsConfig {
  readonly config: SkillsConfig;
  /** The chain the settings were resolved over, nearest first. */
  readonly files: readonly LoadedConfigFile[];
}

/**
 * The project's skills settings, resolved per key over the chain
 * `load` discovers, with the defaults when no file declares them. The
 * staleness check and the post-login tip call it with the loader
 * `skillsConfigLoader` picks, so they agree with the commands on the
 * governing config from any directory. Chain discovery is stat-only
 * until a file exists, so a project without a config never pays a
 * TypeScript transpile.
 */
export async function loadSkillsConfig(
  load: ProjectConfigLoader,
  configPath?: string,
): Promise<Result<LoadedSkillsConfig, SkillsConfigUnusableError>> {
  const loaded = await load(configPath);
  const fileLevel = loaded.diagnostics
    .filter((entry) => entry.section === null)
    .map((entry) => entry.diagnostic);
  const [firstFileLevel, ...otherFileLevel] = fileLevel;
  if (firstFileLevel !== undefined) {
    return Result.err(
      new SkillsConfigUnusableError(
        structuredError(firstFileLevel),
        otherFileLevel,
      ),
    );
  }
  const resolved = resolveSectionOverChain(skillsConfigSection, loaded.files);
  if (!resolved.ok) {
    return Result.err(
      new SkillsConfigUnusableError(
        sectionUnreadableError(resolved.file, resolved.cause),
        [],
      ),
    );
  }
  const section = skillsConfigSection.validate(
    resolved.value,
    resolved.provenance,
  );
  if (!section.ok) {
    return Result.err(
      new SkillsConfigUnusableError(
        sectionInvalidError(resolved.contributors),
        section.diagnostics,
      ),
    );
  }
  return Result.ok({ config: section.value, files: loaded.files });
}

/* The engine raises these same failures for needs.config, but exports
 * no builder for them, so the wording here is this command family's
 * own. Use the engine's once a release exports one. */
function structuredError(diagnostic: Diagnostic): CliStructuredError {
  return new CliStructuredError(diagnostic.code, diagnostic.summary, {
    severity: diagnostic.severity,
    why: diagnostic.why,
    nextActions: diagnostic.nextActions,
    where: diagnostic.where,
    meta: diagnostic.meta,
    docsUrl: diagnostic.docsUrl,
  });
}

const FIX_SECTION = {
  kind: "user-choice" as const,
  label: "Fix the skills section of that file, then run the command again.",
};

function sectionUnreadableError(
  file: string,
  cause: unknown,
): CliStructuredError {
  const message = cause instanceof Error ? cause.message : String(cause);
  return new CliStructuredError(
    "CLI.CONFIG_SECTION_INVALID",
    `The skills section of ${file} could not be read: reading it threw '${message.split("\n", 1)[0]?.trim()}'.`,
    { nextActions: [FIX_SECTION] },
  );
}

function sectionInvalidError(
  contributors: readonly LoadedConfigFile[],
): CliStructuredError {
  const files = contributors.map((file) => file.path);
  return new CliStructuredError(
    "CLI.CONFIG_SECTION_INVALID",
    files.length === 1
      ? `The skills section of ${files[0]} is invalid.`
      : `The skills section, merged from ${files.join(", ")}, is invalid.`,
    { nextActions: [FIX_SECTION] },
  );
}

/** Whether the skills settings come from the anchor's chain: inside a
 *  workspace member, unless `--config` named the file to use. Otherwise
 *  they come from the chain discovered from cwd. */
export function readsAnchorChain(
  anchor: SkillsAnchor,
  configPath: string | undefined,
): boolean {
  return anchor.member !== null && configPath === undefined;
}

/** The loader for the chain that governs the skills settings in the
 *  directory `fromCwd` loads from. */
export function skillsConfigLoader(
  anchor: SkillsAnchor,
  configPath: string | undefined,
  fromCwd: ProjectConfigLoader,
): ProjectConfigLoader {
  return readsAnchorChain(anchor, configPath)
    ? projectConfigLoader(anchor.dir)
    : fromCwd;
}

/** What the skills commands act on: the anchor and the skills settings
 *  that govern it, plus warnings about settings that do not. */
export interface AnchoredSkills {
  readonly anchor: SkillsAnchor;
  readonly config: SkillsConfig;
  readonly diagnostics: readonly Diagnostic[];
}

/**
 * The anchor for a skills command run in `cwd`, and its settings. The
 * engine resolved `config` over `configFiles`, the chain from cwd;
 * inside a workspace member the anchor's chain is read instead, and a
 * `skills` section the member's chain declares outside it is reported,
 * because it has no effect.
 */
export async function anchoredSkills(ctx: {
  readonly cwd: string;
  readonly config: SkillsConfig;
  readonly configFiles: readonly LoadedConfigFile[];
  readonly configPath: string | undefined;
}): Promise<Result<AnchoredSkills, SkillsConfigUnusableError>> {
  const anchor = await resolveSkillsAnchor(ctx.cwd);
  if (!readsAnchorChain(anchor, ctx.configPath)) {
    return Result.ok({ anchor, config: ctx.config, diagnostics: [] });
  }
  const loaded = await loadSkillsConfig(projectConfigLoader(anchor.dir));
  return loaded.map(({ config, files }) => ({
    anchor,
    config,
    diagnostics: ignoredSectionDiagnostics(ctx.configFiles, files, anchor),
  }));
}

function ignoredSectionDiagnostics(
  memberChain: readonly LoadedConfigFile[],
  anchorChain: readonly LoadedConfigFile[],
  anchor: SkillsAnchor,
): Diagnostic[] {
  const governing = new Set(anchorChain.map((file) => file.path));
  const target =
    anchorChain[0]?.path ?? path.join(anchor.dir, "prisma.config.ts");
  return memberChain
    .filter(
      (file) =>
        file.sections[SKILLS_CONFIG_SECTION_NAME] !== undefined &&
        !governing.has(file.path),
    )
    .map((file) => ({
      code: "SKILLS.MEMBER_CONFIG_IGNORED",
      severity: "warn" as const,
      summary: `The skills section in ${file.path} has no effect inside a workspace member: the workspace root's config chooses the agents and the check for the whole workspace.`,
      nextActions: [
        {
          kind: "user-choice" as const,
          label: `Move the skills section to ${target}.`,
        },
      ],
    }));
}

/** The command-facing error: the engine's, with the findings that
 *  accompanied it. */
export function skillsConfigUnusableStructuredError(
  unusable: SkillsConfigUnusableError,
): CliStructuredError {
  const { error, diagnostics } = unusable;
  if (diagnostics.length === 0) {
    return error;
  }
  return new CliStructuredError(error.code, error.message, {
    severity: error.severity,
    why: error.why,
    nextActions: error.nextActions,
    diagnostics: [...error.diagnostics, ...diagnostics],
    where: error.where,
    meta: error.meta,
    docsUrl: error.docsUrl,
  });
}

export const skillsConfigSection = defineConfigSection<SkillsConfig>({
  name: SKILLS_CONFIG_SECTION_NAME,
  validate: (raw) => {
    if (raw === undefined) {
      return { ok: true, value: DEFAULT, diagnostics: [] };
    }
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      return { ok: false, diagnostics: [invalidSection(raw)] };
    }
    // The engine's chain resolver snapshots plain objects, but carries
    // any other object (a class instance) atomically, so its getters —
    // user code that can throw — first run here.
    let check: unknown;
    let rawAgents: unknown;
    try {
      check = (raw as { check?: unknown }).check;
      rawAgents = (raw as { agents?: unknown }).agents;
    } catch {
      return { ok: false, diagnostics: [invalidSection(raw)] };
    }
    if (check !== undefined && typeof check !== "boolean") {
      return { ok: false, diagnostics: [invalidCheck(check)] };
    }
    const agents = validateAgents(rawAgents);
    if (!agents.ok) {
      return { ok: false, diagnostics: [agents.diagnostic] };
    }
    return {
      ok: true,
      value: {
        check: check ?? true,
        agents: agents.agents,
        agentsConfigured: rawAgents !== undefined,
      },
      diagnostics: [],
    };
  },
});
