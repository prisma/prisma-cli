import {
  buildApplication,
  run as runStricli,
  type RouteMap as StricliRouteMap,
} from "@stricli/core";
import { flagRuntime, type PositionalSpec, positionalRuntime } from "../args";
import type {
  CommandFamily,
  CommandRedirect,
  MountedTree,
} from "../command-family";
import type { AnyCommand, Envelope, WorkflowStep } from "../commands";
import type { CommandContext } from "../context";
import type { ActiveCredential } from "../credential-manager";
import type { EngineEvent, JsonOutput, Severity } from "../events";
import type { ManagementApiClient } from "../management-api";
import type { Format, PresentedResult } from "../presentation";
import { CliStructuredError, type Result } from "../protocol";
import type { EngineCommandSnapshot, RunSummary } from "../run-summary";
import type { InputStream, Runtime } from "../runtime";
import {
  type ChildResult,
  type ChildStatusSettlement,
  childExitCode,
  isChildStatusSettlement,
} from "../spawn";
import {
  reportCommandStart,
  type TelemetryDeclaration,
} from "../telemetry/report";
import { type CommandCapabilities, makeContext } from "./command-context";
import { buildCommandList } from "./command-list";
import { buildCommandSnapshot } from "./command-snapshot";
import {
  buildCommandTree,
  buildRedirectTable,
  type CommandTreeEntry,
  type CommandTreeNode,
  matchFlagRedirect,
  matchVerbRedirect,
  type RedirectTable,
} from "./command-tree";
import {
  bareGroupInvocation,
  helpFlagGiven,
  helpTargetPath,
  preParseColorEnabled,
  renderHelp,
} from "./help";
import { checkNeeds, type NeedsOutcome } from "./needs";
import {
  configFlagGivenNoValue,
  outputFormatFlagGiven,
  versionFlagGiven,
} from "./pre-parse-argv";
import { unusedConsentError } from "./prompts";
import { startStream } from "./reporting";
import {
  commandSegments,
  settleBug,
  settleChildStatus,
  settleCommandList,
  settleCommandMoved,
  settleCompleted,
  settleErrored,
  settleSessionCompleted,
  settleThrown,
  settleUnhandled,
  settleVerbatimExitCode,
  settleVersion,
} from "./settlement";
import {
  applySharedFlags,
  configFlagGivenNoValueError,
  defaultInteractive,
  type SharedFlags,
  sniffFormat,
} from "./shared-flags";
import {
  type DelegatedTerminal,
  endAbandonedChild,
  recordSignalDuringSpawn,
} from "./spawn";
import {
  type DeclaredStatements,
  extractStatementFlags,
  routedCommand,
  type StatementFlagValue,
  statementsOf,
} from "./statement-flags";
import {
  buildRoutes,
  capturingText,
  type EngineRunContext,
  usageErrorCode,
} from "./stricli-adapter";

export interface EngineSpec {
  readonly name: string;
  readonly version: string;
  readonly commandFamilies: readonly CommandFamily[];
  readonly groups: Readonly<
    Record<
      string,
      {
        readonly brief: string;
        readonly description?: string;
        /** The group's common path, rendered as a `Workflow` section. */
        readonly workflow?: readonly WorkflowStep[];
      }
    >
  >;
  readonly commands: MountedTree;
  /** Words for the root help card; the engine formats. */
  readonly help?: {
    /** One line after the binary name: what this CLI is. */
    readonly tagline?: string;
    /** A sentence or two under the command list. */
    readonly description?: string;
    /** The CLI's common path, rendered as a `Workflow` section. */
    readonly workflow?: readonly WorkflowStep[];
    /** Same {bin} substitution rule as command examples. */
    readonly examples?: readonly string[];
    readonly docsUrl?: string;
  };
  /** Absent means this CLI reports nothing. */
  readonly telemetry?: TelemetryDeclaration;
}

export interface RunHooks {
  readonly onEvent?: (event: EngineEvent) => void;
  readonly onPresented?: (presented: PresentedResult<unknown>) => void;
  /** Every JSON value written to stdout, in order. */
  readonly onJsonOutput?: (value: JsonOutput) => void;
  /** The run's envelope, once, whichever form printed it. */
  readonly onEnvelope?: (envelope: Envelope) => void;
  /** Fired exactly once per run, after settlement, for runs that
   *  reached a mounted command. Never fired for --help/--version.
   *  Errors thrown by the hook are swallowed — an observer bug must
   *  not break a command. */
  readonly onSettled?: (summary: RunSummary) => void;
  readonly answers?: ReadonlyArray<string | boolean>;
  /** Test seam: an injected `client` becomes ctx.api verbatim. */
  readonly managementApi?: {
    readonly client?: ManagementApiClient;
  };
}

export interface Engine {
  execute(
    argv: readonly string[],
    runtime: Runtime,
    hooks: RunHooks,
  ): Promise<number>;
}

export interface RunState {
  commandId: string;
  docsBaseUrl: string | undefined;
  prefix: readonly string[];
  format: Format;
  logLevel: Severity;
  yes: boolean;
  /** The run's unconsumed `--confirm` values. A consent prompt with a
   *  token removes the value it matched, so one `--confirm` grants one
   *  consent. */
  confirmValues: string[];
  /** Whether --json prints a stream rather than one envelope. Decided
   *  from the command argv routes to, so a reader of a command always
   *  gets one form; false for argv that routes to no command. */
  streams: boolean;
  /** Whether this run prints a document: its command declares
   *  printsDocument, or a flag declaring it was given. */
  printsDocument: boolean;
  /** Whether the stream's `start` event has been written. */
  streamStarted: boolean;
  /** Set when the handler of a command that runs until stopped starts:
   *  from then on a signal is the run's normal end. */
  runsUntilStopped: boolean;
  /** The statements the command argv routes to declares. */
  statements: DeclaredStatements;
  /** Every subject a statement prompt asked about, answered or not. */
  askedSubjects: Set<string>;
  /** Every statement-flag value, in argv order. A statement prompt
   *  marks the value it consumed; one left unconsumed fails a run that
   *  otherwise succeeded. */
  statementValues: StatementFlagValue[];
  interactive: boolean;
  colorEnabled: boolean;
  /** The file `--config` named, if the run named one. */
  configPath: string | undefined;
  resolved: boolean;
  settledExitCode: number | undefined;
  usageErrorText: string | undefined;
  internalErrorText: string | undefined;
  stricliStderr: string;
  /** The stdin iterator a prompt opened, returned when the run settles
   *  so a real process's stdin never keeps the event loop alive. */
  stdinIterator: AsyncIterator<Uint8Array> | undefined;
  /** The run's raw argv — consulted only to derive which flag NAMES
   *  were explicitly passed for the settlement snapshot. */
  argv: readonly string[];
  /** Flags the parse could not resolve, spelled as the user typed them
   *  and without their leading dashes; consulted for flag redirects. */
  unresolvedFlagNames: string[];
  /** The value-free snapshot captured when a command mounted;
   *  undefined for runs that never reached one (help, usage errors). */
  snapshot: EngineCommandSnapshot | undefined;
  /** Set while ctx.spawn is awaiting a child that owns the terminal:
   *  signals are recorded rather than acted on, and commentary is
   *  buffered. */
  delegatedTerminal: DelegatedTerminal | undefined;
  /** How the run's most recent completed child ended, as ctx.spawn
   *  reported it. The engine's own record: what ctx.lastChild()
   *  returns, and the only status exitWithChildStatus can settle. */
  lastChild: ChildResult | undefined;
  /** How many prompts are reading the terminal. Claimed before a
   *  prompt's first await, so an unawaited prompt still blocks
   *  ctx.spawn from handing the same terminal to a child. */
  activePrompts: number;
  /** True while a prompt waits for the user's keystrokes or line. A
   *  signal then cancels the prompt (promptCancel). A SIGINT is the
   *  user declining, as Ctrl-C at the prompt is, and settles 3; a
   *  SIGTERM also ends the run as a delivered signal, 143. Once
   *  promptCancel has fired, the next signal force-exits. */
  readingPrompt: boolean;
  promptCancel: AbortController;
  /** Set while a ctx.packages operation is in flight. It serializes the
   *  operations against each other, and blocks ctx.spawn: a child
   *  writing the terminal directly while the manager's output is being
   *  streamed leaves the two in no defined order. */
  packageOperationRunning: boolean;
  /** The signal the engine delivered to this run, if one reached it.
   *  The engine's own record of how the run ended: a run a signal
   *  terminated settles 128 + that signal's number whatever its handler
   *  concluded, and no handler can author those codes. */
  deliveredSignal: "SIGINT" | "SIGTERM" | undefined;
  /** A signal past the first delivery recorded during a live child.
   *  Once the run has settled, the engine force-exits with the code it
   *  settled. */
  pendingForceExit: "SIGINT" | "SIGTERM" | undefined;
  /** The credential the needs check resolved for a
   *  `credentials: "child"` command, carried to the spawn path so it
   *  is never re-resolved. */
  spawnCredential: ActiveCredential | undefined;
}

export interface Invocation {
  /** The name of the binary the user ran, substituted for `{bin}`. */
  readonly cliName: string;
  /** The version createCli was given, behind ctx.cli. */
  readonly cliVersion: string;
  readonly runtime: Runtime;
  readonly hooks: RunHooks;
  readonly now: () => Date;
  /** Waits, or returns early when the signal fires. The engine's only
   *  timer, injectable so waiting paths (prompt.browserWait) run
   *  instantly under test. */
  readonly delay: (ms: number, signal: AbortSignal) => Promise<void>;
  readonly state: RunState;
  /** The engine-owned abort signal behind ctx.signal, fed by the
   *  runtime's signal subscription. */
  readonly signal: AbortSignal;
  /** Every config section name the mounted command families declare —
   *  the closed set of top-level keys prisma.config.ts may contain. */
  readonly configSections: readonly string[];
  /** The engine's whole signal policy, reachable so ctx.spawn can
   *  replay recorded signals through exactly the delivered path. */
  readonly deliverSignal: (signal: "SIGINT" | "SIGTERM") => void;
}

export function buildEngine(
  spec: EngineSpec,
  options?: {
    readonly now?: () => Date;
    readonly delay?: (ms: number, signal: AbortSignal) => Promise<void>;
  },
): Engine {
  return new EngineImpl(spec, options?.now, options?.delay);
}

/** Returning the iterator is how the engine tells the host it has
 *  stopped reading. On a real terminal the host's iterator may be
 *  awaiting a keystroke that never comes, and its return cannot settle
 *  before the host stops reading, so the run does not wait for it. */
function releaseStdin(state: RunState): void {
  const iterator = state.stdinIterator;
  if (iterator === undefined) {
    return;
  }
  state.stdinIterator = undefined;
  void iterator.return?.()?.catch(() => {});
}

/** Resolves on the timer OR on the signal, whichever comes first — the
 *  caller decides what an abort means, and no timer outlives the run. */
function waitFor(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    const finish = (): void => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal.addEventListener("abort", finish, { once: true });
  });
}

type ErasedHandler = (
  args: {
    readonly flags: Record<string, unknown>;
    readonly positionals: Record<string, unknown>;
  },
  ctx: CommandContext<unknown, number>,
) => Promise<
  Result<PresentedResult<unknown> | ChildStatusSettlement, CliStructuredError>
>;

type ErasedSessionHandler = (
  args: {
    readonly flags: Record<string, unknown>;
    readonly positionals: Record<string, unknown>;
  },
  ctx: CommandContext<unknown, number>,
) => Promise<Result<undefined | ChildStatusSettlement, CliStructuredError>>;

type ErasedServerHandler = (
  args: {
    readonly flags: Record<string, unknown>;
    readonly positionals: Record<string, unknown>;
  },
  io: {
    readonly stdin: InputStream;
    readonly stdout: { write(text: string): void };
    readonly stderr: { write(text: string): void };
    readonly signal: AbortSignal;
    readonly cwd: string;
    readonly env: Readonly<Record<string, string | undefined>>;
    readonly config: unknown;
  },
) => Promise<number>;

export class EngineImpl implements Engine {
  private readonly spec: EngineSpec;
  private readonly tree: CommandTreeNode;
  private readonly root: StricliRouteMap<EngineRunContext>;
  private readonly redirects: RedirectTable;
  private readonly now: () => Date;
  private readonly delay: (ms: number, signal: AbortSignal) => Promise<void>;
  private readonly configSections: readonly string[];

  constructor(
    spec: EngineSpec,
    now: () => Date = () => new Date(),
    delay: (ms: number, signal: AbortSignal) => Promise<void> = waitFor,
  ) {
    this.spec = spec;
    this.now = now;
    this.delay = delay;
    this.configSections = declaredConfigSections(spec);
    this.tree = buildCommandTree(spec);
    this.root = buildRoutes(
      spec,
      this.tree,
      "",
      (invocation, entry, flags, values) =>
        this.executeMounted(invocation, entry, flags, values),
    );
    this.redirects = buildRedirectTable(spec);
  }

  async execute(
    argv: readonly string[],
    runtime: Runtime,
    hooks: RunHooks,
  ): Promise<number> {
    const format = sniffFormat(argv);
    const state: RunState = {
      commandId: "",
      docsBaseUrl: undefined,
      prefix: [],
      format,
      streams: false,
      printsDocument: false,
      streamStarted: false,
      runsUntilStopped: false,
      logLevel: "info",
      yes: false,
      confirmValues: [],
      statements: {},
      askedSubjects: new Set(),
      statementValues: [],
      interactive: defaultInteractive(runtime),
      /** Pre-parse resolution so a run that never mounts a command — an
       *  unknown command, a parse failure — still colours its
       *  diagnostics; applySharedFlags re-resolves after parsing. */
      colorEnabled: preParseColorEnabled(argv, runtime, "stderr"),
      configPath: undefined,
      resolved: false,
      settledExitCode: undefined,
      usageErrorText: undefined,
      internalErrorText: undefined,
      stricliStderr: "",
      stdinIterator: undefined,
      argv,
      unresolvedFlagNames: [],
      snapshot: undefined,
      delegatedTerminal: undefined,
      lastChild: undefined,
      activePrompts: 0,
      readingPrompt: false,
      promptCancel: new AbortController(),
      packageOperationRunning: false,
      deliveredSignal: undefined,
      pendingForceExit: undefined,
      spawnCredential: undefined,
    };
    const startedAtMs = this.now().getTime();
    const controller = new AbortController();
    /** The engine neither aborts nor exits while a child owns the
     *  terminal: it records, and the affordance replays on child exit,
     *  so the engine always outlives the child. */
    const deliverSignal = (signal: "SIGINT" | "SIGTERM"): void => {
      if (state.delegatedTerminal !== undefined) {
        recordSignalDuringSpawn(state.delegatedTerminal, signal);
        return;
      }
      if (
        state.deliveredSignal !== undefined ||
        state.promptCancel.signal.aborted
      ) {
        runtime.exit(signal === "SIGTERM" ? 143 : 130);
        return;
      }
      if (state.readingPrompt) {
        state.promptCancel.abort(signal);
        if (signal === "SIGINT") {
          return;
        }
      }
      state.deliveredSignal = signal;
      controller.abort(signal);
    };
    const unsubscribe = runtime.onSignal(deliverSignal);
    const invocation: Invocation = {
      cliName: this.spec.name,
      cliVersion: this.spec.version,
      runtime,
      hooks: { ...hooks },
      now: this.now,
      delay: this.delay,
      state,
      signal: controller.signal,
      configSections: this.configSections,
      deliverSignal,
    };
    if (versionFlagGiven(argv)) {
      unsubscribe();
      return settleVersion(this.spec, invocation);
    }
    if (configFlagGivenNoValue(argv)) {
      unsubscribe();
      settleErrored(invocation, configFlagGivenNoValueError());
      return 2;
    }
    if (helpFlagGiven(argv) || bareGroupInvocation(this.tree, argv)) {
      unsubscribe();
      if (format === "json") {
        return settleCommandList(
          invocation,
          buildCommandList(this.spec, helpTargetPath(this.tree, argv)),
        );
      }
      /** Never fires telemetry, like --version. */
      renderHelp(
        this.spec,
        this.tree,
        argv,
        {
          format,
          colorEnabled: preParseColorEnabled(argv, runtime, "stdout"),
        },
        runtime.stdout,
      );
      return 0;
    }
    const retired = this.retiredPathBeneathCommand(argv);
    if (retired !== undefined) {
      unsubscribe();
      const exitCode = settleCommandMoved(
        this.spec,
        invocation,
        retired,
        retired.from.replaceAll(" ", "."),
      );
      this.fireOnSettled(invocation, exitCode, startedAtMs);
      return exitCode;
    }
    const stricliArgv = this.prepareRoutedCommand(
      invocation,
      argv,
      startedAtMs,
    );
    if (typeof stricliArgv === "number") {
      unsubscribe();
      return stricliArgv;
    }
    const stricliProcess = {
      /** stricli writes only help text here. In json mode stdout carries
       *  only JSON, so help prose goes to stderr instead. */
      stdout: {
        write: (text: string) =>
          (state.format === "json" ? runtime.stderr : runtime.stdout).write(
            text,
          ),
      },
      stderr: {
        write: (text: string) => {
          state.stricliStderr += text;
        },
      },
      env: { ...runtime.env, STRICLI_NO_COLOR: "1" },
      exitCode: undefined as number | string | null | undefined,
    };
    const app = buildApplication<EngineRunContext>(this.root, {
      name: this.spec.name,
      scanner: {
        caseStyle: "allow-kebab-for-camel",
        allowArgumentEscapeSequence: true,
      },
      localization: { text: capturingText(state) },
    });
    try {
      await runStricli(app, [...stricliArgv], {
        process: stricliProcess,
        forCommand: (info) => {
          state.prefix = info.prefix;
          return { process: stricliProcess, invocation };
        },
      });
    } finally {
      unsubscribe();
      releaseStdin(state);
    }
    const exitCode =
      state.settledExitCode !== undefined
        ? state.settledExitCode
        : this.settleRouting(invocation, stricliProcess.exitCode);
    this.fireOnSettled(invocation, exitCode, startedAtMs);
    // Settlement chose the code and printed it in the envelope; the
    // force exit only stops handles a signal left open.
    if (state.pendingForceExit !== undefined) {
      runtime.exit(exitCode);
    }
    return exitCode;
  }

  /** What the engine settles about the command argv routes to before
   *  the parser runs: a server command refuses an output format, the
   *  output form is fixed, and statement flags come out of argv. Returns
   *  the argv left for the parser, or the exit code of a run that has
   *  already settled. */
  private prepareRoutedCommand(
    invocation: Invocation,
    argv: readonly string[],
    startedAtMs: number,
  ): readonly string[] | number {
    const routed = routedCommand(this.tree, argv);
    if (routed?.def.kind === "server-command" && outputFormatFlagGiven(argv)) {
      return this.refuseServerFormat(invocation, routed);
    }
    invocation.state.streams =
      routed !== undefined && streamsOutput(routed.def);
    return this.takeStatementFlags(invocation, routed, argv, startedAtMs) ?? 2;
  }

  /** A server command's stdout belongs to its protocol client, so it
   *  takes no output format, and the refusal renders on stderr. */
  private refuseServerFormat(
    invocation: Invocation,
    routed: CommandTreeEntry,
  ): number {
    const state = invocation.state;
    state.format = "human";
    state.commandId = routed.id;
    state.docsBaseUrl = routed.docsBaseUrl;
    const command = `${this.spec.name} ${routed.id.replaceAll(".", " ")}`;
    settleErrored(
      invocation,
      new CliStructuredError(
        "CLI.INVALID_ARGUMENTS",
        `\`${command}\` speaks its own protocol on stdin and stdout, and takes no output format`,
        {
          why: "`--json` and `--format` choose how a command prints its result. This command prints no result: a client program reads its stdout.",
          nextActions: [
            {
              kind: "user-choice",
              label: "Run it again without --json or --format.",
            },
          ],
        },
      ),
    );
    return 2;
  }

  /** The routed command's statement flags come out of argv before the
   *  parser sees it. Returns the argv left for the parser, or undefined
   *  when a statement flag was malformed and the run has settled. */
  private takeStatementFlags(
    invocation: Invocation,
    routed: CommandTreeEntry | undefined,
    argv: readonly string[],
    startedAtMs: number,
  ): readonly string[] | undefined {
    const state = invocation.state;
    if (routed === undefined) {
      return argv;
    }
    state.statements = statementsOf(routed.def);
    const extraction = extractStatementFlags(argv, state.statements);
    if (!extraction.ok) {
      state.commandId = routed.id;
      state.docsBaseUrl = routed.docsBaseUrl;
      state.snapshot = buildCommandSnapshot(routed.id, routed.def, argv, []);
      settleErrored(invocation, extraction.error);
      this.fireOnSettled(invocation, 2, startedAtMs);
      return undefined;
    }
    state.statementValues = extraction.values;
    return extraction.argv;
  }

  /** A retired path beneath a mounted command, such as `dev up` beside
   *  `dev`. The parser would hand `up` to `dev` as a positional, so the
   *  redirect is matched first: a retired child's name wins over the
   *  positional, as a live child's name does. */
  private retiredPathBeneathCommand(
    argv: readonly string[],
  ): CommandRedirect | undefined {
    const routed = routedCommand(this.tree, argv);
    if (routed === undefined) {
      return undefined;
    }
    const redirect = matchVerbRedirect(this.redirects, attemptedPath(argv));
    return redirect !== undefined &&
      redirect.from.split(" ").length > routed.id.split(".").length
      ? redirect
      : undefined;
  }

  /** stricli routed or parsed nothing runnable. */
  private settleRouting(
    invocation: Invocation,
    stricliExitCode: number | string | null | undefined,
  ): number {
    const matched = this.matchRedirect(invocation.state, stricliExitCode);
    if (matched === undefined) {
      return settleUnhandled(this.spec, invocation, stricliExitCode);
    }
    return settleCommandMoved(
      this.spec,
      invocation,
      matched.redirect,
      matched.commandId,
    );
  }

  private matchRedirect(
    state: RunState,
    stricliExitCode: number | string | null | undefined,
  ):
    | { readonly redirect: CommandRedirect; readonly commandId: string }
    | undefined {
    const failure =
      typeof stricliExitCode === "number"
        ? usageErrorCode(stricliExitCode)
        : undefined;
    if (failure === "CLI.UNKNOWN_COMMAND") {
      const redirect = matchVerbRedirect(
        this.redirects,
        attemptedPath(state.argv),
      );
      return redirect === undefined
        ? undefined
        : { redirect, commandId: redirect.from.replaceAll(" ", ".") };
    }
    if (failure !== "CLI.INVALID_ARGUMENTS") {
      return undefined;
    }
    const segments = commandSegments(this.spec, state.prefix);
    const redirect = matchFlagRedirect(
      this.redirects,
      segments.join(" "),
      state.unresolvedFlagNames,
    );
    return redirect === undefined
      ? undefined
      : { redirect, commandId: segments.join(".") };
  }

  /** The onSettled delivery: once per run, after the exit code is
   *  final, only for runs that mounted a command (--help, --version,
   *  and pre-mount usage errors leave no snapshot and fire nothing).
   *  A throwing hook is swallowed — observation must not break runs. */
  private fireOnSettled(
    invocation: Invocation,
    exitCode: number,
    startedAtMs: number,
  ): void {
    const { state, hooks } = invocation;
    if (state.snapshot === undefined || hooks.onSettled === undefined) {
      return;
    }
    const summary: RunSummary = {
      commandId: state.commandId,
      exitCode,
      durationMs: this.now().getTime() - startedAtMs,
      snapshot: state.snapshot,
    };
    try {
      hooks.onSettled(summary);
    } catch {
      // Swallowed by contract: a telemetry bug must not break a command.
    }
  }

  /** A host that mounts a maySpawn command without a spawn adapter is
   *  misconfigured. Refuse before needs or handler side effects. */
  private refuseUnspawnable(
    invocation: Invocation,
    entry: CommandTreeEntry,
  ): boolean {
    const state = invocation.state;
    if (!entry.def.maySpawn) {
      return false;
    }
    if (invocation.runtime.spawn === undefined) {
      // The run is doomed, and refuses here, before the needs check,
      // rather than mid-handler after side effects.
      state.format = "human";
      settleBug(
        invocation,
        new Error(
          `@prisma/cli-engine: command '${entry.id}' declares maySpawn but the Runtime supplies no spawn adapter`,
        ),
      );
      return true;
    }
    return false;
  }

  /** Every mounted handler settles the same way: an abandoned child
   *  wins over the handler's own outcome, a failure settles errored, a
   *  child-status value settles as that child's exit, and any other
   *  value is the command's own completion. */
  private async settleHandlerOutcome<T>(
    invocation: Invocation,
    entry: CommandTreeEntry,
    runHandler: () => Promise<
      Result<T | ChildStatusSettlement, CliStructuredError>
    >,
    settleCompletion: (value: T) => void,
  ): Promise<void> {
    const state = invocation.state;
    try {
      const result = await runHandler();
      if (await this.settleAbandonedChild(invocation, false)) {
        return;
      }
      state.resolved = true;
      const unused = unusedConsentError(state);
      if (!result.ok) {
        settleErrored(invocation, result.failure, result.failure.diagnostics);
      } else if (unused !== undefined && succeeded(state, result.value)) {
        settleErrored(invocation, unused);
      } else if (isChildStatusSettlement(result.value)) {
        settleChildStatus(invocation, entry.def, result.value);
      } else {
        settleCompletion(result.value);
      }
    } catch (cause) {
      if (await this.settleAbandonedChild(invocation, true, cause)) {
        return;
      }
      state.resolved = true;
      settleThrown(invocation, cause);
    }
  }

  /** The telemetry fire, at command start: once per run, from the
   *  parse-time snapshot, before the handler and before any command
   *  output. A CLI that declared no telemetry block reports nothing —
   *  no config read, no disclosure, no mint, no seam call. Runs that
   *  never mount a command never reach here and so never report. */
  private fireTelemetry(invocation: Invocation): void {
    const { snapshot } = invocation.state;
    if (this.spec.telemetry === undefined || snapshot === undefined) {
      return;
    }
    reportCommandStart({
      host: invocation.runtime,
      telemetry: this.spec.telemetry,
      name: this.spec.name,
      version: this.spec.version,
      snapshot,
    });
  }

  private async executeMounted(
    invocation: Invocation,
    entry: CommandTreeEntry,
    rawFlags: Record<string, unknown>,
    values: readonly (string | undefined)[],
  ): Promise<void> {
    const state = invocation.state;
    state.commandId = entry.id;
    state.docsBaseUrl = entry.docsBaseUrl;
    state.snapshot = buildCommandSnapshot(
      entry.id,
      entry.def,
      state.argv,
      values,
    );
    this.fireTelemetry(invocation);
    if (entry.def.kind === "server-command") {
      await this.executeServer(invocation, entry, rawFlags);
      return;
    }
    if (this.refuseUnspawnable(invocation, entry)) {
      return;
    }
    let needsOutcome: NeedsOutcome;
    try {
      applySharedFlags(state, rawFlags as SharedFlags, invocation.runtime);
      if (state.format === "json" && state.streams) {
        startStream(invocation, entry.id);
      }
      needsOutcome = await checkNeeds(entry.def, invocation);
    } catch (cause) {
      // The child preflight can be awaiting the token endpoint when the
      // user interrupts; settleThrown keeps an abort a signal settlement
      // rather than reporting it as an engine bug.
      settleThrown(invocation, cause);
      return;
    }
    if (needsOutcome.kind === "errored") {
      settleErrored(invocation, needsOutcome.error, needsOutcome.diagnostics);
      return;
    }
    if (needsOutcome.kind === "bug") {
      settleBug(invocation, needsOutcome.cause);
      return;
    }
    state.spawnCredential = needsOutcome.spawnCredential;
    const handler: unknown = entry.def.handler;
    const args = {
      flags: declaredFlags(entry.def, rawFlags),
      positionals: distributePositionals(entry.def, values),
    };
    state.printsDocument = printsDocument(entry.def, args.flags);
    const ctx = makeContext(
      invocation,
      entry.def,
      needsOutcome.config,
      needsOutcome.configFiles,
      declaredCapabilities(entry.def),
    );
    state.runsUntilStopped = runsUntilStopped(entry.def);
    if (entry.def.kind === "session-command") {
      await this.settleHandlerOutcome<undefined>(
        invocation,
        entry,
        () => (handler as ErasedSessionHandler)(args, ctx),
        () => settleSessionCompleted(invocation),
      );
      return;
    }
    await this.settleHandlerOutcome<PresentedResult<unknown>>(
      invocation,
      entry,
      () => (handler as ErasedHandler)(args, ctx),
      (presented) => settleCompleted(invocation, entry.def, presented),
    );
  }

  /** The handler resolved or threw with its child still live. The
   *  engine ends that child — SIGTERM, the ruled grace period, then
   *  SIGKILL — and waits for it to exit before settling the run as a
   *  construction error, so no run finishes under a live child. */
  private async settleAbandonedChild(
    invocation: Invocation,
    threw: boolean,
    cause?: unknown,
  ): Promise<boolean> {
    const state = invocation.state;
    const terminal = state.delegatedTerminal;
    if (terminal === undefined) {
      return false;
    }
    await endAbandonedChild(terminal);
    state.resolved = true;
    const how = threw
      ? ` (the handler threw: ${String(cause instanceof Error ? cause.message : cause).split("\n")[0]})`
      : "";
    settleBug(
      invocation,
      new Error(
        `@prisma/cli-engine: command '${state.commandId}' resolved while a child was still live — a handler must stay suspended on the ctx.spawn promise until the child ends${how}`,
      ),
    );
    return true;
  }

  /** The stdio handoff: a foreign client owns the conversation, so the
   *  engine hands over the streams and stays out of stdout. The handler
   *  returns the exit code directly; there is no envelope. */
  private async executeServer(
    invocation: Invocation,
    entry: CommandTreeEntry,
    rawFlags: Record<string, unknown>,
  ): Promise<void> {
    const state = invocation.state;
    state.format = "human";
    let needsOutcome: NeedsOutcome;
    try {
      needsOutcome = await checkNeeds(entry.def, invocation);
    } catch (cause) {
      settleThrown(invocation, cause);
      return;
    }
    if (needsOutcome.kind === "errored") {
      settleErrored(invocation, needsOutcome.error, needsOutcome.diagnostics);
      return;
    }
    if (needsOutcome.kind === "bug") {
      settleBug(invocation, needsOutcome.cause);
      return;
    }
    const handler: unknown = entry.def.handler;
    const runtime = invocation.runtime;
    const args = { flags: declaredFlags(entry.def, rawFlags), positionals: {} };
    try {
      const exitCode = await (handler as ErasedServerHandler)(args, {
        stdin: runtime.stdin,
        stdout: runtime.stdout,
        stderr: runtime.stderr,
        signal: invocation.signal,
        cwd: runtime.cwd,
        env: runtime.env,
        config: needsOutcome.config,
      });
      if (!Number.isInteger(exitCode) || exitCode < 0 || exitCode > 255) {
        settleBug(
          invocation,
          new Error(
            `@prisma/cli-engine: the '${entry.id}' server command returned exit code ${String(exitCode)}, which is not an integer in 0-255`,
          ),
        );
        return;
      }
      settleVerbatimExitCode(invocation, exitCode);
    } catch (cause) {
      settleThrown(invocation, cause);
    }
  }
}

/** Read defensively: a definition built by an older engine carries
 *  neither field, and a session command always streams. */
function streamsOutput(def: AnyCommand): boolean {
  return (
    def.kind === "session-command" ||
    def.streams === true ||
    def.runsUntilStopped === true
  );
}

function printsDocument(
  def: AnyCommand,
  flags: Readonly<Record<string, unknown>>,
): boolean {
  return (
    def.printsDocument === true ||
    Object.entries(def.args.flags).some(
      ([key, flagSpec]) =>
        flagRuntime(flagSpec).printsDocument === true && flags[key] === true,
    )
  );
}

function runsUntilStopped(def: AnyCommand): boolean {
  return def.kind === "session-command" || def.runsUntilStopped === true;
}

function succeeded(state: RunState, value: unknown): boolean {
  if (!isChildStatusSettlement(value)) {
    return true;
  }
  return state.lastChild !== undefined && childExitCode(state.lastChild) === 0;
}

/** The path the user typed, for argv that routed to no command: the
 *  leading tokens up to the first flag or argument escape. */
function attemptedPath(argv: readonly string[]): readonly string[] {
  const segments: string[] = [];
  for (const token of argv) {
    if (token.startsWith("-")) {
      break;
    }
    segments.push(token);
  }
  return segments;
}

/** The closed set of config section names. Every mounted command
 *  contributes the section it needs, whether it reaches the tree
 *  through a command family or on its own — the shell mounts its own
 *  commands with no family, and a section the CLI cannot name is a
 *  section its own command could never read. Every other top-level key
 *  in prisma.config.ts is reported by the config needs check. */
function declaredConfigSections(spec: EngineSpec): readonly string[] {
  return [
    ...new Set(
      [
        ...spec.commandFamilies.map(
          (commandFamily) => commandFamily.configSection?.name,
        ),
        ...Object.values(spec.commands).map((def) => def.needs.config?.name),
      ].filter((name): name is string => name !== undefined),
    ),
  ];
}

function declaredCapabilities(def: AnyCommand): CommandCapabilities {
  if (def.kind !== "result-command") {
    return { managesCredentials: false, installsPackages: false };
  }
  return {
    managesCredentials: def.managesCredentials,
    installsPackages: def.installsPackages,
  };
}

function declaredFlags(
  def: AnyCommand,
  rawFlags: Record<string, unknown>,
): Record<string, unknown> {
  const flags: Record<string, unknown> = {};
  for (const key of Object.keys(def.args.flags)) {
    flags[key] = rawFlags[key];
  }
  return flags;
}

function distributePositionals(
  def: AnyCommand,
  values: readonly (string | undefined)[],
): Record<string, unknown> {
  const positionals: Record<string, unknown> = {};
  let cursor = 0;
  for (const [key, spec] of Object.entries<PositionalSpec<unknown>>(
    def.args.positionals,
  )) {
    if (positionalRuntime(spec).type === "variadic") {
      positionals[key] = values
        .slice(cursor)
        .filter((value) => value !== undefined);
      cursor = values.length;
    } else {
      positionals[key] = values[cursor];
      cursor += 1;
    }
  }
  return positionals;
}
