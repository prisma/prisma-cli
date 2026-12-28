import { constants } from "node:fs";
import {
  access,
  chmod,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import type {
  Block,
  LoadedConfigFile,
  Presentations,
} from "@prisma/cli-engine";
import {
  defineCommand,
  flag,
  noDataLines,
  realpathOr,
} from "@prisma/cli-engine";
import type { Diagnostic, NextAction } from "@prisma/cli-engine/protocol";
import { CliStructuredError, notOk, ok } from "@prisma/cli-engine/protocol";
import { CLI_NAME } from "../cli-name";
import { resolveInstallCommandSync } from "../lib/agent/package-manager";
import {
  type AgentName,
  isKnownAgent,
  KNOWN_AGENTS,
} from "../lib/skills/allowlist";
import { resolveSkillsAnchor, type SkillsAnchor } from "../lib/skills/anchor";
import { hasSkillsSyncHook } from "../lib/skills/member-leftovers";
import { readSkillsStatus } from "../lib/skills/status";
import { syncSkills } from "../lib/skills/sync";
import { getCliVersion } from "../lib/version";
import { withoutNulls } from "../output/without-nulls";
import { outputSchemaFor } from "../result-schemas";
import {
  type AnchoredSkills,
  anchoredSkills,
  type SkillsConfig,
  skillsConfigSection,
  skillsConfigUnusableStructuredError,
} from "./skills/config";
import type { SkillsSyncJson } from "./skills/json";
import { memberHookLeftoverDiagnostic } from "./skills/member";
import { syncPresentations } from "./skills/presentation";
import type { SkillsSyncResult } from "./skills/results";
import {
  packageReports,
  unmanagedDirectoryDiagnostics,
  versionConflictDiagnostics,
} from "./skills/sync";

export const POSTINSTALL_SCRIPT = "prisma skills sync || exit 0";

export type InitPostinstallOutcome = "added" | "exists" | "kept" | "skipped";

export type InitDependencyOutcome = "added" | "declared" | "skipped";

/** Present on a "skipped" outcome that no flag explains, because the
 *  step belongs at a root: "workspace-member" inside a workspace member,
 *  whatever else governs it, otherwise "governing-config" when another
 *  prisma.config.ts governs the directory. In a member the postinstall
 *  report keeps it when --postinstall adds only the dev dependency. */
export type InitSkipReason = "governing-config" | "workspace-member";

/** What `init` prints under `--json`: one report per step. */
export interface InitJson {
  postinstall: {
    /** `added`, `exists`, `kept` or `skipped`. */
    outcome: InitPostinstallOutcome;
    /** Why the step was skipped, when no flag explains it. */
    reason?: InitSkipReason;
    /** The postinstall script init found or wrote; left out when the
     *  user's is not a string, and on `skipped`. */
    script?: string;
    /** `added`, `declared` or `skipped`. */
    dependency: InitDependencyOutcome;
  };
  config: {
    /** `created`, `exists` or `skipped`. */
    outcome: InitConfigOutcome;
    /** The agents the scaffold lists; left out when nothing was written
     *  or in a workspace member. */
    agents?: string[];
  };
  /** The skills sync. Not `skills`, which is a skills report's list. */
  skillsSync: {
    outcome: InitSkillsOutcome;
    reason?: InitSkipReason;
    /** What the sync did; left out when it did not run. */
    sync?: SkillsSyncJson;
  };
}

export interface InitPostinstallReport {
  readonly outcome: InitPostinstallOutcome;
  readonly reason?: InitSkipReason;
  /** The postinstall script init found or wrote: its own on "added" and
   *  "exists", the user's own on "kept". Left out of `--json` when the
   *  user's is not a string, and on "skipped", which every run in a
   *  workspace member reports, because init never manages a member's
   *  hook. */
  readonly script: string | null;
  /** The prisma dev dependency: "declared" when any dependency field
   *  already names prisma, "skipped" when the manifest edit did not
   *  happen. */
  readonly dependency: InitDependencyOutcome;
}

/** "up-to-date" is reserved for a project that has skills installed and
 *  current; each way the sync had nothing to work on names itself.
 *  "no-agents": the config records `agents: []`. "no-packages": no
 *  allowlisted Prisma package is installed. "no-skills": packages are
 *  installed but their versions ship no skills. */
export type InitSkillsOutcome =
  | "synced"
  | "up-to-date"
  | "no-agents"
  | "no-packages"
  | "no-skills"
  | "failed"
  | "skipped";

export interface InitSkillsReport {
  readonly outcome: InitSkillsOutcome;
  readonly reason?: InitSkipReason;
  /** What the sync did; left out of `--json` when it did not run. */
  readonly sync: SkillsSyncResult | null;
}

export type InitConfigOutcome = "created" | "exists" | "skipped";

export interface InitConfigReport {
  readonly outcome: InitConfigOutcome;
  /** The agents list the scaffold carries. Left out of `--json` when
   *  nothing was written, or when the scaffold is in a workspace member,
   *  whose skills settings live in the workspace root's config. */
  readonly agents: readonly AgentName[] | null;
}

export interface InitResult {
  readonly postinstall: InitPostinstallReport;
  readonly config: InitConfigReport;
  readonly skills: InitSkillsReport;
}

interface Step<TReport> {
  readonly report: TReport;
  /** The step's human lines; null when the skills sync ran, whose
   *  outcome renders through the shared sync presentation instead. */
  readonly lines: readonly Block[] | null;
  readonly diagnostics: readonly Diagnostic[];
  readonly next?: readonly NextAction[];
}

function summary(status: "ok" | "info" | "warn", text: string): Block {
  return { kind: "summary", status, text };
}

const APPEND_ADVICE = {
  kind: "user-choice" as const,
  label: `Append "${POSTINSTALL_SCRIPT}" to your postinstall script yourself to resync the skills on every install.`,
};

function addDependencyAdvice(version: string): NextAction {
  return {
    kind: "user-choice",
    label: `Add "prisma": "${version}" to devDependencies yourself, then run your package manager's install.`,
  };
}

function noPackageJsonDiagnostic(
  version: string,
  hookAttempted: boolean,
): Diagnostic {
  return {
    code: "INIT.NO_PACKAGE_JSON",
    severity: "warn",
    summary: `There is no package.json in this directory, so ${notAdded(hookAttempted)}.`,
    nextActions: [
      {
        kind: "user-choice",
        label: `Run ${CLI_NAME} init from the directory that holds your package.json.`,
      },
      addDependencyAdvice(version),
    ],
  };
}

/** In a workspace member init never adds the hook, so a manifest
 *  problem only stops the dev dependency. */
function notAdded(hookAttempted: boolean): string {
  return hookAttempted
    ? "the postinstall hook and the prisma dev dependency were not added"
    : "the prisma dev dependency was not added";
}

function unreadablePackageJsonDiagnostic(
  version: string,
  hookAttempted: boolean,
): Diagnostic {
  return {
    code: "INIT.PACKAGE_JSON_UNREADABLE",
    severity: "warn",
    summary: `package.json could not be parsed, so ${notAdded(hookAttempted)}.`,
    nextActions: [
      ...(hookAttempted ? [APPEND_ADVICE] : []),
      addDependencyAdvice(version),
    ],
  };
}

function unwritablePackageJsonDiagnostic(
  hookNeeded: boolean,
  dependencyNeeded: boolean,
  version: string,
): Diagnostic {
  return {
    code: "INIT.PACKAGE_JSON_UNWRITABLE",
    severity: "warn",
    summary: "package.json could not be written, so init left it unchanged.",
    nextActions: [
      ...(hookNeeded ? [APPEND_ADVICE] : []),
      ...(dependencyNeeded ? [addDependencyAdvice(version)] : []),
    ],
  };
}

function scriptsNotAnObjectDiagnostic(
  dependencyNeeded: boolean,
  version: string,
): Diagnostic {
  return {
    code: "INIT.SCRIPTS_NOT_AN_OBJECT",
    severity: "warn",
    summary:
      "The scripts field in package.json is not an object, so init left it alone.",
    nextActions: [
      APPEND_ADVICE,
      ...(dependencyNeeded ? [addDependencyAdvice(version)] : []),
    ],
  };
}

const FOREIGN_POSTINSTALL_DIAGNOSTIC: Diagnostic = {
  code: "INIT.POSTINSTALL_KEPT",
  severity: "warn",
  summary:
    "package.json already has a postinstall script, so init left it alone.",
  nextActions: [APPEND_ADVICE],
};

function devDependenciesNotAnObjectDiagnostic(version: string): Diagnostic {
  return {
    code: "INIT.DEV_DEPENDENCIES_NOT_AN_OBJECT",
    severity: "warn",
    summary:
      "The devDependencies field in package.json is not an object, so init did not add the prisma dev dependency.",
    nextActions: [
      {
        kind: "user-choice",
        label: `Fix the devDependencies field so it is an object, then add "prisma": "${version}" yourself and run your package manager's install.`,
      },
    ],
  };
}

function configSnippet(agents: readonly AgentName[]): string {
  return `skills: { agents: [${agents.map((agent) => `"${agent}"`).join(", ")}] }`;
}

/** The same never-touch discipline as the postinstall step's
 *  foreign-script rule: a prisma.config.ts the user already has is
 *  theirs, and init only says what to add. */
function configKeptDiagnostic(agents: readonly AgentName[]): Diagnostic {
  return {
    code: "INIT.CONFIG_KEPT",
    severity: "warn",
    summary:
      "prisma.config.ts already exists, so init left it alone instead of writing the skills section.",
    nextActions: [
      {
        kind: "user-choice",
        label: `Add ${configSnippet(agents)} to the object passed to definePrismaConfig in prisma.config.ts.`,
      },
    ],
  };
}

/** In a workspace member, `--skills` named other agents than the
 *  workspace root's config, which init never edits. */
function rootAgentsDifferDiagnostic(
  agents: readonly AgentName[],
  rootConfigFile: string,
): Diagnostic {
  return {
    code: "INIT.CONFIG_KEPT",
    severity: "warn",
    summary: `--skills names other agents than the workspace root's config, which chooses them for the whole workspace, so init synced the root config's agents, removed nothing, and left ${rootConfigFile} alone.`,
    nextActions: [
      {
        kind: "user-choice",
        label: `Add ${configSnippet(agents)} to the object passed to definePrismaConfig in ${rootConfigFile}, then run skills sync.`,
      },
    ],
  };
}

function configUnwritableDiagnostic(agents: readonly AgentName[]): Diagnostic {
  return {
    code: "INIT.CONFIG_UNWRITABLE",
    severity: "warn",
    summary: "prisma.config.ts could not be written, so init skipped it.",
    nextActions: [
      {
        kind: "user-choice",
        label: `Create a prisma.config.ts whose definePrismaConfig call carries ${configSnippet(agents)}.`,
      },
    ],
  };
}

function skillsSyncFailedDiagnostic(cause: unknown): Diagnostic {
  return {
    code: "INIT.SKILLS_SYNC_FAILED",
    severity: "warn",
    summary: `The agent skills could not be synced: ${cause instanceof Error ? cause.message : String(cause)}`,
    nextActions: [
      {
        kind: "run-command",
        label: "Retry the sync on its own",
        command: `${CLI_NAME} skills sync`,
      },
    ],
  };
}

const FIRST_INDENT = /\n([ \t]+)"/;

/** The indentation the file already uses, so the rewrite matches it. */
function detectIndent(source: string): string {
  return FIRST_INDENT.exec(source)?.[1] ?? "  ";
}

const BOM = "\uFEFF";

export function isPlainObject(
  value: unknown,
): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseManifestObject(source: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(source);
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export interface ManifestFile {
  readonly path: string;
  readonly object: Record<string, unknown>;
  readonly source: string;
  readonly bom: string;
  readonly crlf: boolean;
}

type ManifestRead =
  | { readonly kind: "missing" }
  | { readonly kind: "unparseable" }
  | { readonly kind: "parsed"; readonly file: ManifestFile };

export async function readManifest(cwd: string): Promise<ManifestRead> {
  const manifestPath = path.join(cwd, "package.json");
  let raw: string;
  try {
    raw = await readFile(manifestPath, "utf8");
  } catch {
    return { kind: "missing" };
  }
  const bom = raw.startsWith(BOM) ? BOM : "";
  const source = bom === "" ? raw : raw.slice(BOM.length);
  const object = parseManifestObject(source);
  if (object === null) {
    return { kind: "unparseable" };
  }
  return {
    kind: "parsed",
    file: {
      path: manifestPath,
      object,
      source,
      bom,
      crlf: source.includes("\r\n"),
    },
  };
}

/** Writes the edited object back in the file's own indentation, BOM and
 *  line endings; false when the write fails. */
export async function writeManifest(file: ManifestFile): Promise<boolean> {
  const { source, crlf } = file;
  let rewritten = JSON.stringify(file.object, null, detectIndent(source));
  if (crlf) {
    rewritten = rewritten.replaceAll("\n", "\r\n");
  }
  const eol = crlf ? "\r\n" : "\n";
  return await replaceFile(
    file.path,
    `${file.bom}${rewritten}${source.endsWith("\n") ? eol : ""}`,
  );
}

/** Writes beside the file and renames over it, so a failed write never
 *  leaves it half-written. A file the user cannot write is left alone,
 *  as a plain write would leave it. */
async function replaceFile(
  filePath: string,
  content: string,
): Promise<boolean> {
  let target: string;
  try {
    target = await realpath(filePath);
    await access(target, constants.W_OK);
  } catch {
    return false;
  }
  const temp = `${target}.prisma-init-${process.pid}.tmp`;
  try {
    const { mode } = await stat(target);
    await writeFile(temp, content, "utf8");
    await chmod(temp, mode);
    await rename(temp, target);
    return true;
  } catch {
    await rm(temp, { force: true }).catch(() => undefined);
    return false;
  }
}

export const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
] as const;

/** A declaration in any field, at any version or range, counts — init
 *  never second-guesses a version the user chose. */
function declaresPrisma(manifest: Record<string, unknown>): boolean {
  return DEPENDENCY_FIELDS.some((field) => {
    const value = manifest[field];
    return isPlainObject(value) && Object.hasOwn(value, "prisma");
  });
}

interface DependencyPlan {
  /** No dependency field declares prisma yet. */
  readonly needed: boolean;
  /** Needed, and devDependencies can take it. */
  readonly edit: boolean;
  /** The report's dependency outcome when init does not add it. */
  readonly kept: InitDependencyOutcome;
  readonly lines: readonly Block[];
  readonly diagnostics: readonly Diagnostic[];
}

/** A devDependencies value that is not an object stays untouched, the
 *  same way a malformed scripts field does. */
function planDependency(
  manifest: Record<string, unknown>,
  version: string,
): DependencyPlan {
  const needed = !declaresPrisma(manifest);
  const blocked =
    needed &&
    manifest.devDependencies !== undefined &&
    !isPlainObject(manifest.devDependencies);
  return {
    needed,
    edit: needed && !blocked,
    ...dependencyBlock(blocked, version),
  };
}

function addDevDependency(
  manifest: Record<string, unknown>,
  version: string,
): void {
  const devDependencies = isPlainObject(manifest.devDependencies)
    ? manifest.devDependencies
    : {};
  manifest.devDependencies = { ...devDependencies, prisma: version };
}

async function addPostinstallHook(
  cwd: string,
): Promise<Step<InitPostinstallReport>> {
  const version = getCliVersion();
  const read = await readManifest(cwd);
  if (read.kind === "missing") {
    return {
      report: { outcome: "skipped", script: null, dependency: "skipped" },
      lines: [
        summary("warn", "No package.json here; postinstall hook skipped."),
      ],
      diagnostics: [noPackageJsonDiagnostic(version, true)],
    };
  }
  if (read.kind === "unparseable") {
    return {
      report: { outcome: "skipped", script: null, dependency: "skipped" },
      lines: [
        summary(
          "warn",
          "package.json could not be parsed; postinstall hook skipped.",
        ),
      ],
      diagnostics: [unreadablePackageJsonDiagnostic(version, true)],
    };
  }

  const { file } = read;
  const dependency = planDependency(file.object, version);

  if (
    file.object.scripts !== undefined &&
    !isPlainObject(file.object.scripts)
  ) {
    return {
      report: {
        outcome: "kept",
        script: null,
        dependency: dependency.needed ? "skipped" : "declared",
      },
      lines: [
        summary(
          "warn",
          "The scripts field in package.json is not an object; left untouched.",
        ),
      ],
      diagnostics: [scriptsNotAnObjectDiagnostic(dependency.needed, version)],
    };
  }

  const scripts = (file.object.scripts as Record<string, unknown>) ?? {};
  const existing = scripts.postinstall;

  if (existing !== undefined && existing !== POSTINSTALL_SCRIPT) {
    return keepForeignPostinstall(cwd, file, existing, dependency, version);
  }

  return writeHookAndDependency({
    cwd,
    file,
    scripts,
    hookNeeded: existing === undefined,
    dependency,
  });
}

/** The user's own postinstall script is left alone; the dev dependency
 *  is still added, because the scaffolded config imports from it. */
async function keepForeignPostinstall(
  cwd: string,
  file: ManifestFile,
  script: unknown,
  dependency: DependencyPlan,
  version: string,
): Promise<Step<InitPostinstallReport>> {
  const kept = {
    outcome: "kept" as const,
    script: typeof script === "string" ? script : null,
  };
  const keptLine = summary(
    "warn",
    "package.json has its own postinstall script; left untouched.",
  );

  if (!dependency.edit) {
    return {
      report: { ...kept, dependency: dependency.kept },
      lines: [keptLine, ...dependency.lines],
      diagnostics: [FOREIGN_POSTINSTALL_DIAGNOSTIC, ...dependency.diagnostics],
    };
  }

  addDevDependency(file.object, version);
  if (!(await writeManifest(file))) {
    return {
      report: { ...kept, dependency: "skipped" },
      lines: [
        keptLine,
        summary("warn", "package.json could not be written; left unchanged."),
      ],
      diagnostics: [
        FOREIGN_POSTINSTALL_DIAGNOSTIC,
        unwritablePackageJsonDiagnostic(false, true, version),
      ],
    };
  }
  return {
    report: { ...kept, dependency: "added" },
    lines: [keptLine, addedDependencyLine(version)],
    next: [installAddedDependencyAction(cwd)],
    diagnostics: [FOREIGN_POSTINSTALL_DIAGNOSTIC],
  };
}

async function writeHookAndDependency(edit: {
  cwd: string;
  file: ManifestFile;
  scripts: Record<string, unknown>;
  hookNeeded: boolean;
  dependency: DependencyPlan;
}): Promise<Step<InitPostinstallReport>> {
  const { file, hookNeeded, dependency } = edit;
  const version = getCliVersion();

  if (!hookNeeded && !dependency.edit) {
    return {
      report: {
        outcome: "exists",
        script: POSTINSTALL_SCRIPT,
        dependency: dependency.kept,
      },
      lines: [ALREADY_HOOKED, ...dependency.lines],
      diagnostics: dependency.diagnostics,
    };
  }

  if (hookNeeded) {
    file.object.scripts = { ...edit.scripts, postinstall: POSTINSTALL_SCRIPT };
  }
  if (dependency.edit) {
    addDevDependency(file.object, version);
  }

  if (!(await writeManifest(file))) {
    return {
      report: {
        outcome: hookNeeded ? "skipped" : "exists",
        script: hookNeeded ? null : POSTINSTALL_SCRIPT,
        // A failed write skips only what the write would have added; a
        // dependency the manifest already declares stays declared.
        dependency: dependency.edit ? "skipped" : dependency.kept,
      },
      lines: [
        summary("warn", "package.json could not be written; left unchanged."),
        ...dependency.lines,
      ],
      diagnostics: [
        unwritablePackageJsonDiagnostic(hookNeeded, dependency.edit, version),
        ...dependency.diagnostics,
      ],
    };
  }

  return manifestEditedStep(edit.cwd, hookNeeded, dependency, version);
}

const ALREADY_HOOKED: Block = {
  kind: "summary",
  status: "info",
  text: "The postinstall hook is already in package.json.",
};

/** What a blocked (non-object) devDependencies field contributes to
 *  every outcome: its warning line, its diagnostic, and the outcome the
 *  untouched dependency reports. */
function dependencyBlock(
  blocked: boolean,
  version: string,
): {
  lines: readonly Block[];
  diagnostics: readonly Diagnostic[];
  kept: InitDependencyOutcome;
} {
  if (!blocked) {
    return { lines: [], diagnostics: [], kept: "declared" };
  }
  return {
    lines: [
      summary(
        "warn",
        "The devDependencies field in package.json is not an object; prisma was not added.",
      ),
    ],
    diagnostics: [devDependenciesNotAnObjectDiagnostic(version)],
    kept: "skipped",
  };
}

/** Detection walks ancestor package.json and lockfiles, and runs after
 *  the manifest edit already landed — a directory it cannot read must
 *  not fail the init, and guessing npm would name the wrong manager, so
 *  the fallback advice names none. The same guard the post-login tip
 *  puts around this walk. */
function installAddedDependencyAction(cwd: string): NextAction {
  try {
    return {
      kind: "run-command",
      label: "Install the added prisma dev dependency",
      command: resolveInstallCommandSync(cwd),
    };
  } catch {
    return {
      kind: "user-choice",
      label:
        "Run your package manager's install to fetch the added prisma dev dependency.",
    };
  }
}

function addedDependencyLine(version: string): Block {
  return summary(
    "ok",
    `Added "prisma": "${version}" to devDependencies in package.json.`,
  );
}

function manifestEditedStep(
  cwd: string,
  hookNeeded: boolean,
  dependency: DependencyPlan,
  version: string,
): Step<InitPostinstallReport> {
  return {
    report: {
      outcome: hookNeeded ? "added" : "exists",
      script: POSTINSTALL_SCRIPT,
      dependency: dependency.edit ? "added" : dependency.kept,
    },
    lines: [
      hookNeeded
        ? summary(
            "ok",
            `Added "postinstall": "${POSTINSTALL_SCRIPT}" to package.json.`,
          )
        : ALREADY_HOOKED,
      ...(dependency.edit ? [addedDependencyLine(version)] : []),
      ...dependency.lines,
    ],
    next: dependency.edit ? [installAddedDependencyAction(cwd)] : [],
    diagnostics: dependency.diagnostics,
  };
}

/** What the scaffold contains: the effective agents list, spelled the
 *  way a user would write it by hand, or no skills section at all in a
 *  workspace member. */
export function renderConfigScaffold(
  agents: readonly AgentName[] | null,
): string {
  const skills =
    agents === null
      ? []
      : [
          "  skills: {",
          `    agents: [${agents.map((agent) => `"${agent}"`).join(", ")}],`,
          "  },",
        ];
  return [
    'import { definePrismaConfig } from "prisma/config";',
    "",
    "export default definePrismaConfig({",
    ...skills,
    "});",
    "",
  ].join("\n");
}

/** A config that already sets skills.agents — the engine evaluated it,
 *  so this is the file's meaning, not a text match — needs no advice.
 *  Without --skills there is nothing to record either: a config with no
 *  skills.agents already means the default set, including agents added
 *  later. Anything else gets the exact snippet to add; the file itself
 *  is never edited. */
function existingConfigStep(
  agents: readonly AgentName[] | null,
  agentsConfigured: boolean,
  skillsFlagGiven: boolean,
): Step<InitConfigReport> {
  const report: InitConfigReport = { outcome: "exists", agents: null };
  if (agentsConfigured && agents !== null) {
    return {
      report,
      lines: [
        summary("info", "prisma.config.ts already configures skills.agents."),
      ],
      diagnostics: [],
    };
  }
  const needsSnippet = agents !== null && skillsFlagGiven;
  return {
    report,
    lines: [
      summary(
        needsSnippet ? "warn" : "info",
        "prisma.config.ts already exists; left untouched.",
      ),
    ],
    diagnostics: needsSnippet ? [configKeptDiagnostic(agents)] : [],
  };
}

async function scaffoldConfigStep(
  cwd: string,
  agents: readonly AgentName[] | null,
  agentsConfigured: boolean,
  skillsFlagGiven: boolean,
): Promise<Step<InitConfigReport>> {
  const configPath = path.join(cwd, "prisma.config.ts");

  let existing: string | null = null;
  try {
    existing = await readFile(configPath, "utf8");
  } catch {
    existing = null;
  }
  if (existing !== null) {
    return existingConfigStep(agents, agentsConfigured, skillsFlagGiven);
  }

  try {
    // `flag: "wx"` so a file that appears between the check and the
    // write is still never overwritten.
    await writeFile(configPath, renderConfigScaffold(agents), {
      encoding: "utf8",
      flag: "wx",
    });
  } catch {
    return {
      report: { outcome: "skipped", agents: null },
      lines: [
        summary("warn", "prisma.config.ts could not be written; skipped."),
      ],
      diagnostics: agents === null ? [] : [configUnwritableDiagnostic(agents)],
    };
  }

  return {
    report: { outcome: "created", agents },
    lines: [
      summary(
        "ok",
        agents === null
          ? "Created prisma.config.ts."
          : `Created prisma.config.ts with ${configSnippet(agents)}.`,
      ),
    ],
    diagnostics: [],
  };
}

function skillsOutcome(result: SkillsSyncResult): InitSkillsOutcome {
  if (result.synced.length > 0 || result.pruned.length > 0) {
    return "synced";
  }
  if (result.agents.length === 0) {
    return "no-agents";
  }
  if (result.packages.length === 0) {
    return "no-packages";
  }
  if (result.skills.length === 0) {
    return "no-skills";
  }
  return "up-to-date";
}

interface SyncPlan {
  readonly agents: readonly AgentName[];
  /** Whether to remove copies the agents no longer call for. */
  readonly prune: boolean;
  readonly diagnostics: readonly Diagnostic[];
}

/**
 * Outside a workspace member, init syncs the agents `--skills` names
 * (or the config's), as `skills sync` would after the scaffold. In a
 * member it syncs the agents the workspace root's config names, because
 * those copies are the whole workspace's and the member's scaffold
 * records no agents; a `--skills` list that differs removes nothing and
 * is reported with the snippet to add to the root's config.
 */
function syncPlan(
  flagAgents: readonly AgentName[],
  governing: SkillsConfig,
  inWorkspaceMember: boolean,
  rootConfigFile: string,
): SyncPlan {
  if (!inWorkspaceMember) {
    return { agents: flagAgents, prune: true, diagnostics: [] };
  }
  const differs =
    flagAgents.length !== governing.agents.length ||
    flagAgents.some((agent) => !governing.agents.includes(agent));
  return {
    agents: governing.agents,
    prune: !differs,
    diagnostics: differs
      ? [rootAgentsDifferDiagnostic(flagAgents, rootConfigFile)]
      : [],
  };
}

async function syncSkillsStep(
  anchor: SkillsAnchor,
  plan: SyncPlan,
  checkEnabledByConfig: boolean,
): Promise<Step<InitSkillsReport>> {
  const { agents } = plan;
  try {
    const outcome = await syncSkills(
      await readSkillsStatus(anchor.dir, {
        agents,
        orphans: plan.prune,
        members: anchor.members,
      }),
    );
    const result: SkillsSyncResult = {
      projectRoot: outcome.projectRoot,
      agents,
      packages: packageReports(outcome.packages),
      skills: outcome.skills,
      synced: outcome.synced,
      pruned: outcome.pruned,
      refused: outcome.refused,
      checkDisabled: outcome.checkDisabled || !checkEnabledByConfig,
    };
    return {
      report: {
        outcome: skillsOutcome(result),
        sync: result,
      },
      lines: null,
      diagnostics: [
        ...plan.diagnostics,
        ...versionConflictDiagnostics(outcome.packages),
        ...unmanagedDirectoryDiagnostics(outcome.refused),
      ],
    };
  } catch (cause) {
    return {
      report: { outcome: "failed", sync: null },
      lines: [summary("warn", "The agent skills could not be synced.")],
      diagnostics: [skillsSyncFailedDiagnostic(cause)],
    };
  }
}

/** Whether some file on the resolved chain sits in a strict ancestor
 *  directory of cwd. A config in cwd itself does not count, and neither
 *  does one reached sideways (--config to a file elsewhere) — the spec
 *  defers only to an ancestor config. The chain is the one the needs
 *  check loaded before the handler ran, so init's own scaffold never
 *  counts either. Realpath'd on both sides so symlinked layouts compare
 *  like with like. */
function governedByAncestorConfig(
  files: readonly LoadedConfigFile[],
  cwd: string,
): boolean {
  const here = realpathOr(cwd);
  return files.some((file) => {
    const relative = path.relative(realpathOr(path.dirname(file.path)), here);
    return (
      relative !== "" &&
      !relative.startsWith("..") &&
      !path.isAbsolute(relative)
    );
  });
}

const MEMBER_SKIPPED_REPORT: InitPostinstallReport = {
  outcome: "skipped",
  reason: "workspace-member",
  script: null,
  dependency: "skipped",
};

const HOOK_AT_ROOT = `the workspace root's prisma runs the skills hook for the whole workspace, so run ${CLI_NAME} init there`;

const MEMBER_SKIPPED_POSTINSTALL: Step<InitPostinstallReport> = {
  report: MEMBER_SKIPPED_REPORT,
  lines: [
    summary(
      "info",
      `Skipped the postinstall hook and the prisma dev dependency: this directory is inside a workspace member, and ${HOOK_AT_ROOT}. This package needs its own prisma only to run prisma commands from inside it; ${CLI_NAME} orm init adds it, or pass --postinstall to add it now.`,
    ),
  ],
  diagnostics: [],
};

const MEMBER_SKIPPED_SKILLS: Step<InitSkillsReport> = {
  report: { outcome: "skipped", reason: "workspace-member", sync: null },
  lines: [
    summary(
      "info",
      "Skipped the skills sync: this directory is inside a workspace member, so the skills belong at the workspace root. Pass --skills with your agents to sync them there now.",
    ),
  ],
  diagnostics: [],
};

const MEMBER_HOOK_SKIPPED = summary(
  "info",
  `Skipped the postinstall hook: this directory is inside a workspace member, and ${HOOK_AT_ROOT}.`,
);

/** Plain init in a member, usually run after `orm init` added prisma:
 *  a member that already declares it is told so, not offered it. A
 *  manifest that is missing or unreadable is not init's to report here. */
async function memberSkippedPostinstall(
  cwd: string,
): Promise<Step<InitPostinstallReport>> {
  const read = await readManifest(cwd);
  if (read.kind !== "parsed" || !declaresPrisma(read.file.object)) {
    return MEMBER_SKIPPED_POSTINSTALL;
  }
  return {
    report: { ...MEMBER_SKIPPED_REPORT, dependency: "declared" },
    lines: [MEMBER_HOOK_SKIPPED],
    diagnostics: [],
  };
}

/** `--postinstall` in a workspace member adds only the dev dependency,
 *  so prisma commands run from inside the package. The scripts field
 *  plays no part. */
async function addMemberDependency(
  cwd: string,
): Promise<Step<InitPostinstallReport>> {
  const version = getCliVersion();
  const read = await readManifest(cwd);
  if (read.kind === "missing") {
    return {
      report: MEMBER_SKIPPED_REPORT,
      lines: [
        MEMBER_HOOK_SKIPPED,
        summary("warn", "No package.json here; prisma was not added."),
      ],
      diagnostics: [noPackageJsonDiagnostic(version, false)],
    };
  }
  if (read.kind === "unparseable") {
    return {
      report: MEMBER_SKIPPED_REPORT,
      lines: [
        MEMBER_HOOK_SKIPPED,
        summary(
          "warn",
          "package.json could not be parsed; prisma was not added.",
        ),
      ],
      diagnostics: [unreadablePackageJsonDiagnostic(version, false)],
    };
  }

  const dependency = planDependency(read.file.object, version);
  if (!dependency.edit) {
    return {
      report: { ...MEMBER_SKIPPED_REPORT, dependency: dependency.kept },
      lines: [MEMBER_HOOK_SKIPPED, ...dependency.lines],
      diagnostics: dependency.diagnostics,
    };
  }
  addDevDependency(read.file.object, version);
  if (!(await writeManifest(read.file))) {
    return {
      report: MEMBER_SKIPPED_REPORT,
      lines: [
        MEMBER_HOOK_SKIPPED,
        summary("warn", "package.json could not be written; left unchanged."),
      ],
      diagnostics: [unwritablePackageJsonDiagnostic(false, true, version)],
    };
  }
  return {
    report: { ...MEMBER_SKIPPED_REPORT, dependency: "added" },
    lines: [MEMBER_HOOK_SKIPPED, addedDependencyLine(version)],
    next: [installAddedDependencyAction(cwd)],
    diagnostics: [],
  };
}

const ANCESTOR_SKIPPED_POSTINSTALL: Step<InitPostinstallReport> = {
  report: {
    outcome: "skipped",
    reason: "governing-config",
    script: null,
    dependency: "skipped",
  },
  lines: [
    summary(
      "info",
      "Skipped the postinstall hook and the prisma dev dependency: another prisma.config.ts already governs this directory, so both belong at the repository root. Pass --postinstall to add them here anyway.",
    ),
  ],
  diagnostics: [],
};

const ANCESTOR_SKIPPED_SKILLS: Step<InitSkillsReport> = {
  report: { outcome: "skipped", reason: "governing-config", sync: null },
  lines: [
    summary(
      "info",
      "Skipped the skills sync: another prisma.config.ts already governs this directory, so the skills belong at the repository root. Pass --skills with your agents to sync them here anyway.",
    ),
  ],
  diagnostics: [],
};

const SKIPPED_POSTINSTALL: Step<InitPostinstallReport> = {
  report: { outcome: "skipped", script: null, dependency: "skipped" },
  lines: [
    summary(
      "info",
      "Skipped the postinstall hook and the prisma dev dependency (--no-postinstall).",
    ),
  ],
  diagnostics: [],
};

const SKIPPED_SKILLS: Step<InitSkillsReport> = {
  report: { outcome: "skipped", sync: null },
  lines: [summary("info", "Skipped the skills sync (--skills=none).")],
  diagnostics: [],
};

const SKIP_SENTINEL = "none";

function invalidSkillsFlagError(problem: string): CliStructuredError {
  return new CliStructuredError("CLI.INVALID_ARGUMENTS", problem, {
    nextActions: [
      {
        kind: "user-choice",
        label: `Pass --skills a comma-separated list of agents (${KNOWN_AGENTS.join(", ")}), or --skills=${SKIP_SENTINEL} to record that no agent skills are wanted.`,
      },
    ],
  });
}

/** `--skills`: absent defers to the config's agents (every known agent
 *  when there is no config); `none` records the choice — the scaffold
 *  gets `agents: []` and the sync is skipped; otherwise a
 *  comma-separated list of agent names. */
function parseSkillsFlag(
  raw: string | undefined,
  configured: readonly AgentName[],
):
  | { kind: "agents"; agents: readonly AgentName[] }
  | { kind: "skip" }
  | { kind: "invalid"; error: CliStructuredError } {
  if (raw === undefined) {
    return { kind: "agents", agents: configured };
  }
  const names = raw
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name !== "");
  if (names.includes(SKIP_SENTINEL)) {
    return names.length === 1
      ? { kind: "skip" }
      : {
          kind: "invalid",
          error: invalidSkillsFlagError(
            `--skills=${SKIP_SENTINEL} records that no agent skills are wanted, so it cannot be combined with agent names.`,
          ),
        };
  }
  const agents: AgentName[] = [];
  for (const name of names) {
    if (!isKnownAgent(name)) {
      return {
        kind: "invalid",
        error: invalidSkillsFlagError(
          `--skills names '${name}', which this CLI does not know. The known agents are ${KNOWN_AGENTS.join(", ")}.`,
        ),
      };
    }
    if (!agents.includes(name)) {
      agents.push(name);
    }
  }
  if (agents.length === 0) {
    return {
      kind: "invalid",
      error: invalidSkillsFlagError("--skills was given no agent names."),
    };
  }
  return { kind: "agents", agents };
}

/** The skills step when it does not sync: `--skills=none`, or a
 *  directory whose skills belong at a root, unless `--skills` asks. */
function skippedSkillsStep(
  skipFlag: boolean,
  skillsFlagGiven: boolean,
  deferral: InitSkipReason | null,
): Step<InitSkillsReport> | null {
  if (skipFlag) {
    return SKIPPED_SKILLS;
  }
  if (skillsFlagGiven || deferral === null) {
    return null;
  }
  return deferral === "workspace-member"
    ? MEMBER_SKIPPED_SKILLS
    : ANCESTOR_SKIPPED_SKILLS;
}

/** The member rules decide what init does in a workspace member, even
 *  below an ancestor config, so the reason names them. */
function skipReason(
  governedByAncestor: boolean,
  inWorkspaceMember: boolean,
): InitSkipReason | null {
  if (inWorkspaceMember) {
    return "workspace-member";
  }
  return governedByAncestor ? "governing-config" : null;
}

/** A workspace member's scaffold carries no skills section: the
 *  workspace root's config decides the agents for the whole
 *  workspace. */
function scaffoldAgents(
  skillsFlag:
    | { kind: "agents"; agents: readonly AgentName[] }
    | { kind: "skip" },
  inWorkspaceMember: boolean,
): readonly AgentName[] | null {
  if (inWorkspaceMember) {
    return null;
  }
  return skillsFlag.kind === "skip" ? [] : skillsFlag.agents;
}

async function postinstallStep(
  flag: boolean | undefined,
  deferral: InitSkipReason | null,
  cwd: string,
): Promise<Step<InitPostinstallReport>> {
  if (flag === false) {
    return SKIPPED_POSTINSTALL;
  }
  if (deferral === "workspace-member") {
    return flag === true
      ? addMemberDependency(cwd)
      : memberSkippedPostinstall(cwd);
  }
  if (flag === undefined && deferral === "governing-config") {
    return ANCESTOR_SKIPPED_POSTINSTALL;
  }
  return addPostinstallHook(cwd);
}

function initPresentations(
  result: InitResult,
  postinstall: Step<InitPostinstallReport>,
  config: Step<InitConfigReport>,
  skills: Step<InitSkillsReport>,
): Presentations {
  return {
    // `skills` names a skills report's list of skills, so the step is
    // `skillsSync` here.
    json: (): InitJson =>
      withoutNulls({
        postinstall: result.postinstall,
        config: result.config,
        skillsSync: result.skills,
      }),
    next: () => postinstall.next ?? [],
    stdout: noDataLines(
      "init writes files into the project; the card names them, and no value is left to pass on.",
    ),
    human: (ui) => {
      const skillsBlocks =
        result.skills.sync === null
          ? []
          : syncPresentations(result.skills.sync).human(ui);
      return [
        ...(postinstall.lines ?? []),
        ...(config.lines ?? []),
        ...(skills.lines ?? skillsBlocks),
      ];
    },
  };
}

export const initCommand = defineCommand({
  outputSchema: outputSchemaFor("init"),
  help: {
    summary:
      "Prepare this repository for Prisma: config file, dev dependency, AI-agent skills",
    description:
      "Runs locally and calls no platform API. Adds a postinstall script to package.json that keeps the Prisma agent skills in sync on every install, adds prisma to devDependencies at this CLI's exact version when no dependency field declares it, scaffolds a prisma.config.ts recording which agents to install skills for, then syncs the skills once now. Everything lands in the current directory; a prisma.config.ts or postinstall script that already exists is never edited. Rerunning is safe: each step reports what is already done. Inside a workspace member (a package that a pnpm-workspace.yaml or a package.json workspaces field lists), whether or not another prisma.config.ts governs it, the workspace root's prisma runs the skills hook and keeps the skills at the workspace root for every package, so init skips the hook, the prisma dev dependency and the skills sync, and writes a prisma.config.ts without the skills section (the root's config chooses the agents for the whole workspace). There --skills syncs the skills into the workspace root, and --postinstall adds only the prisma dev dependency, which the package needs only to run prisma commands from inside it. Elsewhere, in a directory another prisma.config.ts already governs, init writes only the prisma.config.ts scaffold: the hook, the dev dependency and the skills sync belong at the repository root and are skipped unless --postinstall or --skills asks for them here.",
    examples: [
      "init",
      "init --skills=claude,cursor",
      "init --skills=none",
      "init --no-postinstall",
    ],
  },
  needs: { config: skillsConfigSection },
  args: {
    flags: {
      postinstall: flag.optionalBoolean({
        brief:
          "Add the skills-sync postinstall hook and the prisma dev dependency (--no-postinstall skips both); inside a workspace member, where the workspace root's prisma runs the hook, it adds only the dev dependency, which the package needs only to run prisma commands from inside it",
      }),
      skills: flag.string({
        brief: `Agents to install skills for (comma-separated: ${KNOWN_AGENTS.join(", ")}); '${SKIP_SENTINEL}' records that no agent skills are wanted; inside a workspace member, it turns the sync on, and the workspace root's prisma.config.ts chooses the agents`,
        placeholder: "agents",
      }),
    },
  },
  handler: async (args, ctx) => {
    const skillsFlag = parseSkillsFlag(args.flags.skills, ctx.config.agents);
    if (skillsFlag.kind === "invalid") {
      return notOk(skillsFlag.error);
    }

    const anchor = await resolveSkillsAnchor(ctx.cwd);
    const inWorkspaceMember = anchor.member !== null;
    const deferral = skipReason(
      governedByAncestorConfig(ctx.configFiles, ctx.cwd),
      inWorkspaceMember,
    );
    const skillsSkip = skippedSkillsStep(
      skillsFlag.kind === "skip",
      args.flags.skills !== undefined,
      deferral,
    );
    // The workspace root's config is read only when the sync runs, so a
    // broken one never fails an init that does not sync, and before
    // anything is written, so a failure leaves no partial init.
    let governing: AnchoredSkills | null = null;
    if (skillsSkip === null && skillsFlag.kind === "agents") {
      const anchored = await anchoredSkills(ctx);
      if (anchored.isErr()) {
        return notOk(skillsConfigUnusableStructuredError(anchored.error));
      }
      governing = anchored.value;
    }

    const postinstall = await postinstallStep(
      args.flags.postinstall,
      deferral,
      ctx.cwd,
    );
    const memberHook =
      anchor.member !== null && (await hasSkillsSyncHook(anchor.member))
        ? [memberHookLeftoverDiagnostic(anchor.member, anchor.dir)]
        : [];
    // --skills=none still scaffolds: `agents: []` is the committed
    // record that no agent skills are wanted, so later syncs and the
    // staleness check stay quiet instead of falling back to the
    // default agent set.
    const config = await scaffoldConfigStep(
      ctx.cwd,
      scaffoldAgents(skillsFlag, inWorkspaceMember),
      ctx.config.agentsConfigured,
      args.flags.skills !== undefined,
    );
    const skills =
      governing === null || skillsFlag.kind === "skip"
        ? (skillsSkip ?? SKIPPED_SKILLS)
        : await syncSkillsStep(
            anchor,
            syncPlan(
              skillsFlag.agents,
              governing.config,
              inWorkspaceMember,
              path.join(anchor.dir, "prisma.config.ts"),
            ),
            governing.config.check,
          );

    const result: InitResult = {
      postinstall: postinstall.report,
      config: config.report,
      skills: skills.report,
    };
    return ok(
      ctx.present(
        {
          data: result,
          diagnostics: [
            ...(governing?.diagnostics ?? []),
            ...postinstall.diagnostics,
            ...memberHook,
            ...config.diagnostics,
            ...skills.diagnostics,
          ],
        },
        initPresentations(result, postinstall, config, skills),
      ),
    );
  },
});
