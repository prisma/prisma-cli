import { kebabCase } from "../args";
import type { CommandRedirect } from "../command-family";
import type { CommandList } from "../command-list";
import {
  type AnyCommand,
  type CompletedEnvelope,
  type ErroredEnvelope,
  FORMAT_VERSION,
} from "../commands";
import { PRESENTED, type PresentedResult } from "../presentation";
import {
  CliStructuredError,
  type Diagnostic,
  type NextAction,
} from "../protocol";
import { type ChildStatusSettlement, childExitCode } from "../spawn";
import {
  diagnosticWithBinName,
  nextActionsWithBinName,
  presentedWithBinName,
} from "./bin-name";
import type { EngineSpec, Invocation } from "./engine";
import {
  renderChildNextActionsMarkdown,
  renderCompletedMarkdown,
  renderErroredMarkdown,
} from "./markdown";
import { makePaint } from "./palette";
import {
  diagnosticSection,
  firstLine,
  renderCompletedHuman,
  renderNextAction,
  withDocsUrl,
  writeSections,
} from "./rendering";
import { emitEnvelope } from "./reporting";
import {
  OWN_COMMAND_ROUTE,
  resolveExample,
  substituteBinName,
  usageErrorCode,
} from "./stricli-adapter";

function undocumentedExitCode(
  def: AnyCommand,
  exitCode: number,
): Error | undefined {
  if (exitCode === 0) {
    return undefined;
  }
  const documented =
    def.kind === "result-command" ? Object.keys(def.exitCodes).map(Number) : [];
  if (documented.includes(exitCode)) {
    return undefined;
  }
  return new Error(
    `@prisma/cli-engine: the handler completed with exit code ${exitCode}, which is not 0 or one of the command's documented exit codes`,
  );
}

/** A result is always an object: nothing to report is `{}`. */
function completedEnvelope(fields: {
  readonly commandId: string;
  readonly exitCode: number;
  readonly result: unknown;
  readonly diagnostics: readonly Diagnostic[];
  readonly nextActions: readonly NextAction[];
}): CompletedEnvelope {
  return {
    formatVersion: FORMAT_VERSION,
    ok: true,
    commandId: fields.commandId,
    exitCode: fields.exitCode,
    result: fields.result ?? {},
    diagnostics: fields.diagnostics,
    nextActions: fields.nextActions,
  };
}

/** What an errored settlement says; the engine adds the format version
 *  and the exit code, so the envelope's code is always the run's. */
interface ErroredParts {
  readonly commandId: string;
  readonly error: Diagnostic;
  readonly diagnostics: readonly Diagnostic[];
  readonly nextActions: readonly NextAction[];
}

export function settleCompleted(
  invocation: Invocation,
  def: AnyCommand,
  returned: PresentedResult<unknown>,
): void {
  if (
    typeof returned !== "object" ||
    returned === null ||
    (returned as unknown as Record<symbol, unknown>)[PRESENTED] !== true
  ) {
    settleBug(
      invocation,
      new Error(
        "@prisma/cli-engine: a handler returned ok(...) without a PresentedResult built by ctx.present",
      ),
    );
    return;
  }
  const violation = undocumentedExitCode(def, returned.exitCode);
  if (violation !== undefined) {
    settleBug(invocation, violation);
    return;
  }
  const presented = presentedWithBinName(returned, invocation.cliName);
  const state = invocation.state;
  invocation.hooks.onPresented?.(presented);
  if (stoppedEarly(state)) {
    settleAborted(invocation);
    return;
  }
  const exitCode = runExitCode(invocation, presented.exitCode);
  state.settledExitCode = exitCode;
  if (state.format === "json") {
    emitEnvelope(
      invocation,
      completedEnvelope({
        commandId: state.commandId,
        exitCode,
        result: presented.presentation.json,
        diagnostics: presented.diagnostics.map((diagnostic) =>
          withDocsUrl(state, diagnostic),
        ),
        nextActions: presented.presentation.next,
      }),
    );
    return;
  }
  if (state.format === "markdown") {
    renderCompletedMarkdown(invocation, presented);
    return;
  }
  renderCompletedHuman(invocation, presented);
}

/** A signal stopped a command that does not run until stopped: it did
 *  not finish its job, whatever its handler concluded afterwards. */
function stoppedEarly(state: Invocation["state"]): boolean {
  return state.deliveredSignal !== undefined && !state.runsUntilStopped;
}

/** An error built by an older copy of the engine has no toDiagnostic. */
function diagnosticOf(error: CliStructuredError): Diagnostic {
  if (typeof error.toDiagnostic === "function") {
    return error.toDiagnostic();
  }
  const { ok: _ok, ...diagnostic } = error.toEnvelope();
  return diagnostic;
}

/** The list is typed, but nothing at runtime has checked it: an error
 *  built by another copy of the engine passes `CliStructuredError.is`
 *  on its name, its code and its `toEnvelope` alone, and a handler's
 *  `notOk` failure is checked by nothing at all. A value that is not a
 *  list settles as no accompanying findings rather than reaching the
 *  human renderer and the json envelope as garbage. */
function accompanyingFindings(diagnostics: unknown): readonly Diagnostic[] {
  return Array.isArray(diagnostics)
    ? (diagnostics as readonly Diagnostic[])
    : [];
}

export function settleErrored(
  invocation: Invocation,
  error: CliStructuredError,
  diagnostics: readonly Diagnostic[] = [],
): void {
  const state = invocation.state;
  const findings = accompanyingFindings(diagnostics).map((diagnostic) =>
    diagnosticWithBinName(diagnostic, invocation.cliName),
  );
  const primary = diagnosticWithBinName(
    diagnosticOf(error),
    invocation.cliName,
  );
  const cancelled = error.code === "CLI.PROMPT_CANCELLED";
  // A failure the handler reported after a signal stopped it is part of
  // being stopped: the run reports the abort, and keeps the failure.
  if (!cancelled && stoppedEarly(state)) {
    settleAborted(invocation, [primary, ...findings]);
    return;
  }
  emitErrored(
    invocation,
    {
      commandId: state.commandId,
      error: primary,
      diagnostics: findings,
      nextActions: nextActionsWithBinName(
        error.nextActions,
        invocation.cliName,
      ),
    },
    cancelled ? cancelledExitCode(state) : (stoppedExitCode(state) ?? 2),
  );
}

/** A cancelled prompt exits 3, the user declining, unless a SIGTERM
 *  cancelled it while it waited for input: that ends the run as the
 *  signal it is. */
function cancelledExitCode(state: Invocation["state"]): number {
  return state.promptCancel.signal.reason === "SIGTERM"
    ? signalExitCode("SIGTERM")
    : 3;
}

/** The conventional code for a delivered signal: 128 + its number, so
 *  130 for SIGINT and 143 for SIGTERM. */
function signalExitCode(signal: "SIGINT" | "SIGTERM"): number {
  return signal === "SIGTERM" ? 143 : 130;
}

/**
 * The engine's own signal record decides how a run ends. A run a
 * delivered signal terminated settles 128 + that signal's number even
 * when its handler caught the signal, cleaned up, and returned
 * successfully: the exit code states how the RUN ended, and a handler
 * cannot author it — the documented codes stop at 99.
 *
 * Verbatim codes are the exception, because they were never this CLI's
 * to state: a real child's status (the child owned the terminal and the
 * signal reached it too) and a server command's protocol conclusion
 * both pass through untouched.
 */
function runExitCode(invocation: Invocation, completed: number): number {
  const signal = invocation.state.deliveredSignal;
  return signal === undefined ? completed : signalExitCode(signal);
}

function isAbortCause(cause: unknown, signal: AbortSignal): boolean {
  if (!signal.aborted) {
    return false;
  }
  if (cause === signal.reason) {
    return true;
  }
  return cause instanceof Error && cause.name === "AbortError";
}

export function settleThrown(invocation: Invocation, cause: unknown): void {
  if (isAbortCause(cause, invocation.signal)) {
    settleAborted(invocation);
  } else if (CliStructuredError.is(cause)) {
    settleErrored(invocation, cause, cause.diagnostics);
  } else {
    settleBug(invocation, cause);
  }
}

/**
 * A signal ended the run. For a command that runs until stopped that is
 * its normal end: it settles ok, with 130 or 143, even when its handler
 * threw the abort. Any other command did not finish: CLI.ABORTED.
 */
function settleAborted(
  invocation: Invocation,
  diagnostics: readonly Diagnostic[] = [],
): void {
  const state = invocation.state;
  const signal = state.deliveredSignal;
  if (signal !== undefined && state.runsUntilStopped) {
    settleStopped(invocation, signalExitCode(signal));
    return;
  }
  // The run's signal is aborted from one place, and it records the
  // signal first, so an abort without one would be an engine fault;
  // it settles cancelled rather than claiming a signal that never came.
  emitErrored(
    invocation,
    {
      commandId: state.commandId,
      error: {
        code: "CLI.ABORTED",
        severity: "error",
        summary: "The command was aborted before it completed.",
        nextActions: [],
      },
      diagnostics,
      nextActions: [],
    },
    signal === undefined ? 3 : signalExitCode(signal),
  );
}

/** A command that runs until stopped and was stopped, or a session that
 *  shut down: no presentation, and in json mode one completed envelope
 *  with an empty result. */
function settleStopped(invocation: Invocation, exitCode: number): void {
  const state = invocation.state;
  state.settledExitCode = exitCode;
  if (state.format !== "json") {
    return;
  }
  emitEnvelope(
    invocation,
    completedEnvelope({
      commandId: state.commandId,
      exitCode,
      result: {},
      diagnostics: [],
      nextActions: [],
    }),
  );
}

/**
 * Settle an exit code the engine did not author, verbatim, with no
 * envelope and no presentation: something other than this CLI's code
 * space produced it. The two callers are the child-status settlement
 * and the server-command handoff. A delivered signal does not overrule
 * it — a code from outside is reported as it was received.
 */
export function settleVerbatimExitCode(
  invocation: Invocation,
  exitCode: number,
): void {
  invocation.state.settledExitCode = exitCode;
}

/**
 * The child owned the terminal, so its status becomes the run's
 * verbatim: the one path on which a result command settles a code it
 * never documented, because the code is not the handler's own
 * conclusion, it is the child's.
 *
 * The status comes from the engine's own record of the child, never
 * from the handler, so there is nothing here for a handler to state.
 * Two conditions fence it, both construction errors: the command must
 * declare that it can hand execution to another program, and a child must
 * actually have run.
 *
 * A signal-killed child overrules whatever the handler asked for. The
 * user stopped the run: it settles 128 + the signal number, with no
 * envelope and no next actions, because there is nothing to reproduce.
 */
export function settleChildStatus(
  invocation: Invocation,
  def: AnyCommand,
  settlement: ChildStatusSettlement,
): void {
  if (!def.maySpawn) {
    throw new Error(
      `@prisma/cli-engine: command '${invocation.state.commandId}' returned exitWithChildStatus without declaring maySpawn — only a command that hands the terminal to another program may settle with that program's status`,
    );
  }
  const child = invocation.state.lastChild;
  if (child === undefined) {
    throw new Error(
      `@prisma/cli-engine: command '${invocation.state.commandId}' returned exitWithChildStatus without a child having run — that settlement reports the status of a child ctx.spawn started, and this run started none`,
    );
  }
  const exitCode = childExitCode(child);
  const nextActions = nextActionsWithBinName(
    settlement.nextActions,
    invocation.cliName,
  );
  if (invocation.state.format === "json") {
    settleStructuredChildStatus(invocation, nextActions, child, exitCode);
    return;
  }
  if (child.signal === null) {
    renderChildNextActions(invocation, nextActions);
  }
  settleVerbatimExitCode(invocation, exitCode);
}

function renderChildNextActions(
  invocation: Invocation,
  actions: readonly NextAction[],
): void {
  if (invocation.state.format === "markdown") {
    renderChildNextActionsMarkdown(invocation, actions);
    return;
  }
  const paint = makePaint(invocation.state.colorEnabled);
  for (const action of actions) {
    invocation.runtime.stderr.write(`${renderNextAction(action, paint)}\n`);
  }
}

function settleStructuredChildStatus(
  invocation: Invocation,
  actions: readonly NextAction[],
  child: { readonly exitCode: number | null; readonly signal: string | null },
  exitCode: number,
): void {
  settleVerbatimExitCode(invocation, exitCode);
  const nextActions = child.signal === null ? actions : [];
  if (exitCode === 0) {
    emitEnvelope(
      invocation,
      completedEnvelope({
        commandId: invocation.state.commandId,
        exitCode,
        result: {},
        diagnostics: [],
        nextActions,
      }),
    );
    return;
  }
  const how =
    child.signal === null
      ? `exited with code ${String(child.exitCode ?? "unknown")}`
      : `was terminated by ${child.signal}`;
  emitErrored(
    invocation,
    {
      commandId: invocation.state.commandId,
      error: {
        code: "CLI.CHILD_PROCESS_FAILED",
        severity: "error",
        summary: `The delegated process ${how}.`,
        nextActions,
        meta: { exitCode: child.exitCode, signal: child.signal },
      },
      diagnostics: [],
      nextActions,
    },
    exitCode,
  );
}

/** A session command that returned ok shut down cleanly: no
 *  presentation, and exit 0 — unless a signal ended the run, which
 *  settles 130/143 from the engine's record even though the shutdown
 *  itself succeeded. In json mode the stream still terminates with
 *  exactly one result frame. */
export function settleSessionCompleted(invocation: Invocation): void {
  settleStopped(invocation, runExitCode(invocation, 0));
}

export function settleBug(invocation: Invocation, cause: unknown): void {
  const state = invocation.state;
  const error: Diagnostic = {
    code: "CLI.INTERNAL_ERROR",
    severity: "error",
    summary: firstLine(cause instanceof Error ? cause.message : String(cause)),
    nextActions: [],
  };
  if (stoppedEarly(state)) {
    settleAborted(invocation, [error]);
    return;
  }
  emitErrored(
    invocation,
    {
      commandId: state.commandId,
      error,
      diagnostics: [],
      nextActions: [],
    },
    stoppedExitCode(state) ?? 1,
  );
}

/** A command that runs until stopped and fails while shutting down
 *  reports the failure, but the run still ended by the signal. */
function stoppedExitCode(state: Invocation["state"]): number | undefined {
  return state.runsUntilStopped && state.deliveredSignal !== undefined
    ? signalExitCode(state.deliveredSignal)
    : undefined;
}

/** Settles the run with the given exit code and renders the error in
 *  the run's format. */
export function emitErrored(
  invocation: Invocation,
  parts: ErroredParts,
  exitCode: number,
): void {
  const state = invocation.state;
  state.settledExitCode = exitCode;
  const envelope: ErroredEnvelope = {
    formatVersion: FORMAT_VERSION,
    ok: false,
    commandId: parts.commandId,
    exitCode,
    error: withDocsUrl(state, parts.error),
    diagnostics: parts.diagnostics.map((diagnostic) =>
      withDocsUrl(state, diagnostic),
    ),
    nextActions: parts.nextActions,
  };
  if (state.format === "json") {
    emitEnvelope(invocation, envelope);
    return;
  }
  if (state.format === "markdown") {
    renderErroredMarkdown(invocation, envelope);
    return;
  }
  const paint = makePaint(invocation.state.colorEnabled);
  writeSections(
    [envelope.error, ...envelope.diagnostics].map((diagnostic) =>
      diagnosticSection(diagnostic, paint),
    ),
    invocation.runtime.stderr,
  );
}

/** `--version` prints createCli's version and exits 0. In json mode the
 *  version travels as one bare envelope. */
export function settleVersion(
  spec: EngineSpec,
  invocation: Invocation,
): number {
  const { runtime, state } = invocation;
  if (state.format !== "json") {
    runtime.stdout.write(`${spec.version}\n`);
    return 0;
  }
  emitEnvelope(
    invocation,
    completedEnvelope({
      commandId: "version",
      exitCode: 0,
      result: { version: spec.version },
      diagnostics: [],
      nextActions: [],
    }),
  );
  return 0;
}

/** `--help --json` prints the command list as the run's one envelope. */
export function settleCommandList(
  invocation: Invocation,
  list: CommandList,
): number {
  invocation.state.settledExitCode = 0;
  emitEnvelope(
    invocation,
    completedEnvelope({
      commandId: "help",
      exitCode: 0,
      result: list,
      diagnostics: [],
      nextActions: [],
    }),
  );
  return 0;
}

/** What the user typed that no longer exists: a retired path, or a
 *  retired flag on a command that still exists. */
function retiredInvocation(redirect: CommandRedirect): string {
  if (redirect.flag === undefined) {
    return `\`${redirect.from}\``;
  }
  return `\`--${kebabCase(redirect.flag)}\` on \`${redirect.from}\``;
}

function redirectNextActions(
  redirect: CommandRedirect,
  cliName: string,
): NextAction[] {
  const steps: NextAction[] = redirect.replacement.map((step, index) => ({
    kind: "run-command",
    label:
      redirect.replacement.length === 1
        ? "Use the replacement"
        : `Step ${index + 1}`,
    command: resolveExample(step, cliName),
  }));
  const help: NextAction[] =
    redirect.help === undefined
      ? []
      : [
          {
            kind: "run-command",
            label: "Read its help",
            command: resolveExample(`${redirect.help} --help`, cliName),
          },
        ];
  const docs: NextAction[] =
    redirect.docsUrl === undefined
      ? []
      : [{ kind: "open-url", label: "Read the docs", url: redirect.docsUrl }];
  return [...steps, ...help, ...docs];
}

/** A retired flag can name a server command, whose stdout belongs to a
 *  foreign client — so this settlement renders to stderr for the same
 *  reason settleUnhandled does. */
export function settleCommandMoved(
  spec: EngineSpec,
  invocation: Invocation,
  redirect: CommandRedirect,
  commandId: string,
): number {
  if (spec.commands[redirect.from]?.kind === "server-command") {
    invocation.state.format = "human";
  }
  const nextActions = redirectNextActions(redirect, spec.name);
  emitErrored(
    invocation,
    {
      commandId,
      error: {
        code: redirect.code ?? "CLI.COMMAND_MOVED",
        severity: "error",
        summary:
          redirect.summary === undefined
            ? `${retiredInvocation(redirect)} has been replaced`
            : substituteBinName(redirect.summary, spec.name),
        ...(redirect.reason === undefined ? {} : { why: redirect.reason }),
        nextActions,
      },
      diagnostics: [],
      nextActions,
    },
    2,
  );
  return 2;
}

/** The command path stricli resolved, without the binary name. */
export function commandSegments(
  spec: EngineSpec,
  prefix: readonly string[],
): readonly string[] {
  const path = prefix[0] === spec.name ? prefix.slice(1) : prefix;
  return path.filter((segment) => segment !== OWN_COMMAND_ROUTE);
}

/** Maps stricli's own settlement (parse/route failures, framework bugs)
 *  onto the engine protocol when the pipeline never settled. A failure
 *  addressed at a server command renders to stderr — a foreign client on
 *  the other end of stdout must never receive an engine envelope. */
export function settleUnhandled(
  spec: EngineSpec,
  invocation: Invocation,
  stricliExitCode: number | string | null | undefined,
): number {
  const state = invocation.state;
  const raw = typeof stricliExitCode === "number" ? stricliExitCode : 0;
  if (raw === 0) {
    return 0;
  }
  const segments = commandSegments(spec, state.prefix);
  if (spec.commands[segments.join(" ")]?.kind === "server-command") {
    state.format = "human";
  }
  const usage = usageErrorCode(raw) !== undefined;
  const captured = usage
    ? state.stricliStderr.trim()
    : (state.usageErrorText ??
      state.internalErrorText ??
      state.stricliStderr.trim());
  const full =
    captured.length > 0 ? captured : "The command failed unexpectedly";
  const summary = firstLine(full);
  const remainder = full.slice(full.indexOf("\n") + 1).trim();
  const code = usageErrorCode(raw) ?? "CLI.INTERNAL_ERROR";
  const nextActions =
    code === "CLI.UNKNOWN_COMMAND" ? unknownCommandActions(spec, state) : [];
  const exitCode = usage ? 2 : 1;
  emitErrored(
    invocation,
    {
      commandId: segments.join("."),
      error: {
        code,
        severity: "error",
        summary,
        ...(usage && full.includes("\n") && remainder.length > 0
          ? { why: remainder }
          : {}),
        nextActions,
      },
      diagnostics: [],
      nextActions,
    },
    exitCode,
  );
  return exitCode;
}

function editDistance(a: string, b: string): number {
  const rows = a.length + 1;
  const cols = b.length + 1;
  const d: number[] = Array.from({ length: rows * cols }, () => 0);
  for (let i = 0; i < rows; i += 1) {
    d[i * cols] = i;
  }
  for (let j = 0; j < cols; j += 1) {
    d[j] = j;
  }
  for (let i = 1; i < rows; i += 1) {
    for (let j = 1; j < cols; j += 1) {
      const substitution = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i * cols + j] = Math.min(
        d[(i - 1) * cols + j] + 1,
        d[i * cols + j - 1] + 1,
        d[(i - 1) * cols + j - 1] + substitution,
      );
    }
  }
  return d[rows * cols - 1];
}

/** A misspelling is close (edit distance ≤ 2, and short paths tighter);
 *  anything further is not a suggestion worth making. Every unknown
 *  command at least learns where the command list is. */
function unknownCommandActions(
  spec: EngineSpec,
  state: { readonly argv: readonly string[] },
): NextAction[] {
  const attempted: string[] = [];
  for (const token of state.argv) {
    if (token.startsWith("-")) {
      break;
    }
    attempted.push(token);
  }
  const typed = attempted.join(" ");
  const candidates = new Set<string>(Object.keys(spec.commands));
  for (const path of Object.keys(spec.commands)) {
    const segments = path.split(" ");
    for (let depth = 1; depth < segments.length; depth += 1) {
      candidates.add(segments.slice(0, depth).join(" "));
    }
  }
  const ranked = [...candidates]
    .map((path) => ({ path, distance: editDistance(typed, path) }))
    .filter(
      ({ path, distance }) =>
        distance <=
        Math.max(path.length >= 8 ? 3 : 1, Math.min(2, path.length - 1)),
    )
    .sort((a, b) => a.distance - b.distance)
    .slice(0, 3);
  return [
    ...ranked.map(
      ({ path }): NextAction => ({
        kind: "run-command",
        label: "Did you mean",
        command: `${spec.name} ${path}`,
      }),
    ),
    {
      kind: "run-command",
      label: "List every command",
      command: `${spec.name} --help`,
    },
  ];
}
