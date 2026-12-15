import { type Envelope, FORMAT_VERSION } from "../commands";
import type { EngineEvent, JsonOutput, Severity, StreamEvent } from "../events";
import type { Invocation } from "./engine";
import { renderEventMarkdown } from "./markdown";
import { renderEventHuman } from "./rendering";
import type { DelegatedTerminal } from "./spawn";

/** Commentary buffered during a live child is capped: a session that
 *  holds a converge open for an hour must not accumulate (or later
 *  flush) an unbounded backlog. Events past the cap are dropped and
 *  counted; the flush ends with an explicit dropped-events marker. */
export const SPAWN_COMMENTARY_BUFFER_CAP = 1_000;

export const SEVERITY_RANK: Readonly<Record<Severity, number>> = {
  error: 0,
  warn: 1,
  info: 2,
  verbose: 3,
};

/** The display severity a commentary event is filtered by. `output`
 *  data lines are the command's data, never filtered (undefined). */
function eventDisplaySeverity(event: EngineEvent): Severity | undefined {
  if (event.kind === "message") {
    return event.severity;
  }
  if (event.kind === "output" && event.channel === "data") {
    return undefined;
  }
  return "info";
}

/** report() after the handler resolved is a bug (InternalError). The
 *  run has always settled by the time the resolved flag is observable,
 *  so the only surface left is a stderr note — throwing here would
 *  surface as an unhandled rejection in a detached async context. */
function reportAfterResolution(invocation: Invocation): void {
  invocation.runtime.stderr.write(
    "✘ [CLI.INTERNAL_ERROR] @prisma/cli-engine: report() was called after the handler resolved\n",
  );
}

export function reportEvent(invocation: Invocation, event: EngineEvent): void {
  const state = invocation.state;
  if (state.resolved) {
    reportAfterResolution(invocation);
    return;
  }
  // In human mode the child owns the terminal, so no engine write may
  // interleave with its output; the buffer is flushed in order when the
  // child ends. In json mode the engine keeps stdout (the child is
  // routed to diagnostic stderr), so frames stream live.
  const terminal = state.delegatedTerminal;
  if (terminal !== undefined && state.format !== "json") {
    if (terminal.buffered.length >= SPAWN_COMMENTARY_BUFFER_CAP) {
      terminal.dropped += 1;
      return;
    }
    terminal.buffered.push(event);
    return;
  }
  invocation.hooks.onEvent?.(event);
  if (state.format === "json") {
    // The log level grades commentary for people. A script reading a
    // stream gets every event; a result command prints none.
    if (state.streams) {
      emitStreamFrame(invocation, {
        ...event,
        commandId: state.commandId,
        timestamp: invocation.now().toISOString(),
      });
    }
    return;
  }
  const severity = eventDisplaySeverity(event);
  if (
    severity !== undefined &&
    SEVERITY_RANK[severity] > SEVERITY_RANK[state.logLevel]
  ) {
    return;
  }
  if (state.format === "markdown") {
    renderEventMarkdown(invocation, event);
    return;
  }
  renderEventHuman(invocation, event);
}

export function flushBufferedEvents(
  invocation: Invocation,
  terminal: DelegatedTerminal,
): void {
  for (const event of terminal.buffered) {
    reportEvent(invocation, event);
  }
  if (terminal.dropped > 0) {
    reportEvent(invocation, {
      kind: "message",
      severity: "warn",
      text: `${terminal.dropped} buffered event${terminal.dropped === 1 ? "" : "s"} dropped while a child owned the terminal`,
    });
  }
}

function writeJson(invocation: Invocation, value: JsonOutput): void {
  invocation.runtime.stdout.write(`${JSON.stringify(value)}\n`);
  invocation.hooks.onJsonOutput?.(value);
}

/** A stream's first line is the `start` event. It is written when the
 *  command begins, or before the first other line when the run fails
 *  before that, so every stream starts with it. */
export function startStream(invocation: Invocation, commandId: string): void {
  const state = invocation.state;
  if (state.streamStarted) {
    return;
  }
  state.streamStarted = true;
  writeJson(invocation, {
    kind: "start",
    formatVersion: FORMAT_VERSION,
    commandId,
    timestamp: invocation.now().toISOString(),
  });
}

function emitStreamFrame(invocation: Invocation, frame: StreamEvent): void {
  startStream(invocation, frame.commandId);
  writeJson(invocation, frame);
}

/** Writes the run's envelope under --json: bare for a result command,
 *  or as a stream's closing `result` event. */
export function emitEnvelope(invocation: Invocation, envelope: Envelope): void {
  invocation.hooks.onEnvelope?.(envelope);
  if (!invocation.state.streams) {
    writeJson(invocation, envelope);
    return;
  }
  emitStreamFrame(invocation, {
    kind: "result",
    envelope,
    commandId: envelope.commandId,
    timestamp: invocation.now().toISOString(),
  });
}
