# Code review: slice 1, engine and conventions

Lens: principal engineer (failure modes, operability, blast radius). Range: `origin/main...HEAD` at `32371d25`, branch `lovelace-53/interface-design`, no pull request yet. Spec: `../spec.md`. Design record: `docs/architecture/adrs/0008-what-scripts-may-depend-on.md`. Also read: `AGENTS.md`, `packages/cli-engine/AGENTS.md`, ADR 0004. The repository has no `.drive/CODE-REVIEW.md`.

Checks run (each a single file, through the machine lock): `tests/output-forms.test.ts` and `tests/schemas.test.ts` in `@prisma/cli-engine`: 57 tests pass, no type errors.

## Summary

The engine does what the spec lists, and the tests mostly assert the real behaviour, not just file names. The open problems are at the edges of signal handling: a second signal can make the process exit with a code that differs from the envelope's `exitCode`, and failures thrown after a signal settle differently depending on whether the error is structured. The command list also says plain boolean flags have no `--no-` form, but the parser accepts one.

## What looks solid

- **One place sets the exit code.** `emitErrored` now takes the exit code and writes it to the run state and to the envelope in one step (`settlement.ts`). So every errored path (usage error, unknown command, retired path, failed need, internal error, child failure, abort) gives an envelope `exitCode` equal to the run's settled code. `completedEnvelope` does the same for success. Before this change, each caller set the two separately.
- **The output form is fixed before parsing.** `prepareRoutedCommand` decides `state.streams` from the routed definition before stricli runs. So a usage error on a streaming command still prints a `start` event and a `result` event, and a reader of one command always gets one form. A run that reaches no command (unknown command, `--version`, retired path, `--help --json`) always prints a bare envelope.
- **Definitions from engine 0.10.4 still work.** `streamsOutput`, `runsUntilStopped`, the help maturity label and the command list treat a missing `streams`, `runsUntilStopped`, `printsDocument` or `maturity` as the default. ORM rc.28 and Composer 0.43.0 definitions run on 0.11.0 without crashing.
- **Data-line escaping matches the products' helpers exactly.** I compared `escapeField` in `presentation.ts` with the compiled `fieldText` and `dataLine` in `@prisma/orm-toolchain@8.0.0-rc.28` (`dist/cli.mjs`) and `@prisma/composer-cli@0.43.0` (`dist/family.mjs`). They use the same escape table (backslash, tab, newline, carriage return), the same regular expression, `String()` for non-null values, and an empty string for `null` and `undefined`. String lines are written unchanged, so nothing the products already escaped is escaped twice.
- **The conformance exceptions apply only to the dev channel.** Both entries in `packages/cli/scripts/conformance.ts` set `channel: "dev"`. `applyExceptions` in `packages/cli-conformance/src/checks/tarball.ts` drops any exception whose channel differs from the run's channel. `publish.yml` runs the release with `PUBLISH_CHANNEL: release`, and an unset variable also means release. The pins (`0.10.4` for the families, `0.11.0` for the shell) match the installed peers.
- **The schemas cannot drift silently from the types.** `tests/schemas.type-test.ts` checks that each arktype type and its TypeScript interface are equal in both directions, and includes a test that fails when a field is missing. It is included by `tsconfig.json`, and vitest runs it.
- **The CLI test migration did not weaken assertions.** Across the changed CLI, e2e and engine test files, `expect(` calls removed never outnumber those added, except in `execution.test.ts` (−1), where two assertions were merged into one. Assertions moved from the last stream frame to `result.envelope`. That is equivalent, because `output-forms.test.ts` checks `result.json` equals `[result.envelope]` for a bare run. Event checks that no longer reach stdout (for example `service open`'s endpoint event) now read `result.events`, and the data moved into results or is listed in `deferred.md` for slice 3.

## Findings

### F01: after a second signal, the process exit code can differ from the envelope's `exitCode`

**Location:** `packages/cli-engine/src/execution/engine.ts` lines 540–547; `packages/cli-engine/src/execution/spawn.ts` lines 262–277.

**Issue:** While a child process owns the terminal, the engine records signals instead of acting on them. When the child exits, the first recorded signal is delivered, and a second one sets `pendingForceExit`. The run then settles and writes its envelope. After that, `runtime.exit(130 or 143)` runs, and that code wins. Two examples that happen in practice when someone presses Ctrl-C twice:

- A `maySpawn` command whose child handles SIGINT and exits 0. The child-status settlement writes `ok: true, exitCode: 0`, and then the process exits 130.
- A session command (or one declared `runsUntilStopped`) that gets SIGINT and then SIGTERM. The envelope says `exitCode: 130`, and the process exits 143.

ADR 0008 says `exitCode` "is the process's exit code". A script that reads both values sees them disagree.

**Suggestion:** Settlement decides the exit code; the force exit is only there to stop handles that are still open. So force-exit with `state.settledExitCode`, falling back to the signal's code only if nothing settled. Add a test with `spawnScript` that records two signals and assert `result.exitCode === result.envelope.exitCode`.

### F02: a failure thrown after a signal settles differently depending on its type

**Location:** `packages/cli-engine/src/execution/settlement.ts`: `settleErrored` (around lines 165–200), `settleThrown` (lines 244–252), `settleBug` (around line 437).

**Issue:** For a result command, `settleErrored` treats a structured failure reported after a signal as part of being stopped. It reports `CLI.ABORTED` with exit 130 or 143, and the failure goes into `diagnostics`. `settleBug` does not check this. So a plain `Error` thrown after the signal (for example from a socket or stream the signal closed, rather than an `AbortError`) reports `CLI.INTERNAL_ERROR` with exit 1. The same Ctrl-C then gives a different code depending on what the handler happened to throw.

For a command that runs until stopped (`runsUntilStopped`, or a session command), a structured error thrown during shutdown after the signal gives `ok: false` with exit 2. This conflicts with the rule that being stopped is its normal end. It is a real risk for Composer's `dev`, whose errors pass through `toEngineError`: if its shutdown wraps the abort, every Ctrl-C will report a failure.

Neither path has a test. The error reference states the first behaviour ("that later failure travels in `diagnostics`"), and no test proves it.

**Suggestion:**

- Make `settleBug` check `stoppedEarly(state)` and settle aborted, with the internal error as a diagnostic. This matches the structured path and keeps the bug visible.
- For `runsUntilStopped` and session commands, decide on one rule and test it. One option: when a signal was delivered, settle with `settleStopped` and put the error in `diagnostics`. If shutdown errors should stay failures, write that into ADR 0008's exit-code table instead.
- Add tests for:
  - a result command that throws a structured error after SIGINT: `CLI.ABORTED`, 130, with the failure in `diagnostics`;
  - a result command that throws a plain `Error` after SIGINT;
  - a `runsUntilStopped` command that throws a structured error after SIGTERM.

### F03: the command list says plain boolean flags cannot be negated, but the parser accepts `--no-<flag>`

**Location:** `packages/cli-engine/src/execution/command-list.ts` lines 134–145 and 185–191; `packages/cli-engine/src/execution/stricli-adapter.ts` lines 60–63.

**Issue:** `declaredFlag` sets `negatable` to true only for `optionalBoolean`. The help output does the same. But `flag.boolean` is passed to stricli as `{ kind: "boolean", default: false }` with no `withNegated`, and stricli's scanner allows negation for every boolean flag unless `withNegated: false` is set (`resolveAllowedNegationForFlags` in `@stricli/core/dist/index.js`, line 273). So `--no-dry-run` parses today. The same is true for shared boolean flags declared without `withNegated` (for example `--json` and `--yes`).

The command list is now a promise, and the input to slice 2's compatibility check. If someone later sets `withNegated: false`, scripts using `--no-x` break, and the check cannot see it.

**Suggestion:** Make the parser match the list. Pass `withNegated: false` for `boolean` in `stricliFlagParameter`, and for shared boolean parameters that do not declare it. Add a test that `--no-dry-run` is `CLI.INVALID_ARGUMENTS`. Before 1.0 this is an allowed break. The other way to fix it, reporting `negatable: true`, would promise a form that help never shows.

### F04: until Composer releases, `prisma dev --json` and Ctrl-C behave differently on dev builds

**Location:** `packages/cli/src/cli.ts` (`dev: composerCommandFamily.commands.dev`); `packages/cli/scripts/conformance.ts`.

**Issue:** `@prisma/composer-cli@0.43.0` does not declare `runsUntilStopped`. On engine 0.11.0, during the dev-channel window, `prisma dev --json`:

- prints no events and no `start` line, so its URLs never reach a script while it runs;
- prints one bare envelope only after it stops;
- on Ctrl-C, reports `ok: false`, `CLI.ABORTED`, exit 130, where 0.10.4 reported `ok: true`.

This matches the spec's plan. But anyone using dev builds will see it, and the spec only asks the pull request to state that releases are refused.

**Suggestion:** Add this to the pull request's consequences, next to the release refusal: "dev builds, until Composer and the ORM release on 0.11.0: `prisma dev` streams nothing under `--json` and reports a stop as `CLI.ABORTED`". Also name Composer's `dev` declaring `runsUntilStopped: true` as part of the Composer release that removes the exception.

### F05: the published JSON Schema documents are never checked against real output

**Location:** `packages/cli-engine/tests/schemas.test.ts`; `packages/cli-engine/src/exports/schemas.ts`; `packages/cli-engine/package.json` (`"arktype": "^2.2.7"`).

**Issue:**

- The "real output validates" tests use the arktype validators. The emitted JSON Schema documents, which is what an outside reader uses, are only pinned by snapshot. Nothing shows that arktype's conversion keeps the same meaning. Three places where it could differ: the negative-lookahead `pattern` for unknown event kinds, the `anyOf` for the envelope union, and `Record<string, unknown>` becoming `additionalProperties: {}`.
- The schemas are built when the module is imported, from whatever arktype version the reader's install resolves within `^2.2.7`. So the published schema text can change without an engine release. The snapshot only checks this repository's lockfile.

**Suggestion:**

- In `schemas.test.ts`, validate the same real runs (completed, errored, every stream line, the command list) with a draft 2020-12 validator, such as Ajv's 2020 build, against `envelopeSchema`, `streamEventSchema` and `commandListSchema`. Also check that the "rejects what is wrong" cases fail.
- Either pin arktype exactly, or write the JSON documents at build time and export them as static values.

### F06: no test checks that the envelope's `exitCode` equals the process's code on non-zero paths other than exit 2

**Location:** `packages/cli-engine/tests/output-forms.test.ts` lines 417–432; `tests/spawn.test.ts` lines 170–232; `tests/prompts.test.ts` and `tests/prompt-signals.test.ts`.

**Issue:** The table test that compares `result.envelope.exitCode` with `result.exitCode` covers only paths that exit 2. These paths check the process code or the envelope, never both:

- child status (3, 5, 130, and 1 for an unknown termination);
- a cancelled prompt under `--json` (3, or 143 under SIGTERM);
- an internal error (1);
- a declared code from 4 to 99 on an errored settlement.

The equality holds by construction today. But it is the invariant ADR 0008 promises, and F01 shows it can break outside `emitErrored`.

**Suggestion:** Extend the `test.each` in "the envelope's fields" with these paths, asserting `result.envelope?.exitCode === result.exitCode`.

### F07: a second signal ends the run with no envelope, and no document says so

**Location:** `packages/cli-engine/src/execution/engine.ts` lines 424–429; `docs/product/output-conventions.md` (Streaming JSON Shape); ADR 0008 (stream rules).

**Issue:** A second SIGINT or SIGTERM with no child running calls `runtime.exit` at once. A result command then prints nothing, and a stream stops without its `result` event. The documents say "the last is `result`" without exception. A script waiting for the envelope may hang or misread the run. This is reasonable behaviour, but readers are not told about it.

**Suggestion:** Add one sentence to output conventions and to ADR 0008's stream rules: "A second SIGINT or SIGTERM ends the run at once: no envelope is printed, and the exit code is 130 or 143." Add a test that asserts it.

## Deferred (out of scope)

- **Results that are not objects, or that hold `null`.** The envelope schema says `result` is an object, and the engine only turns `undefined` or `null` into `{}`. Commands that return other shapes or `null` fields are changed in slices 3 to 5, per command. Out of scope because the spec leaves each command's own result to those slices.
- **Data reported only in events by result commands** (`service domain wait`, `version promote`, `delete`, `rollback`, `start`, `stop`). These are already listed in `.drive/projects/project-toolchain/deferred.md` for slice 3.
- **Refusing string data lines from commands that do not print a document.** The spec puts this in a later engine release, after the products move to field arrays.
- **Composer's `dev` declaring `runsUntilStopped`.** That change belongs in Composer's repository (F04 covers what this pull request says about it).

## Already addressed

First review round: nothing to list.

## Acceptance-criteria verification

| AC | Verdict | Detail |
| --- | --- | --- |
| 1: a result command prints one bare envelope; failures before the handler and runs that reach no command print a bare envelope | **PASS** | `emitEnvelope` writes a bare envelope when `state.streams` is false. Tests in `output-forms.test.ts` check stdout is exactly one line (`greet`), and that a bare errored envelope is printed for a failed need, an unknown flag, a malformed statement flag, an unknown command, a retired path, `--config=` and `--version --json`. |
| 2: `streams`, `runsUntilStopped` and session commands stream, from `start` (with `formatVersion`) to `result` | **PASS** | `streamsOutput` and `startStream` implement this. Tests check the exact lines of `deploy` (start, message, result), a session, `dev` with `runsUntilStopped`, and that a usage error on a streaming command is still a stream. |
| 3: envelope fields and key order; `{}` for undefined or null results, including session and child-status settlements | **PASS** | `completedEnvelope` and `emitErrored` build the keys in the promised order. Tests check key order for both kinds, `nothing`/`nullish` giving `{}`, child status giving `{}` (`converge`), and sessions giving `{}` (`lifetimes.test.ts`). |
| 4: log level never changes JSON | **PASS** | In JSON mode, `reportEvent` returns before the severity filter. A test checks `--quiet`, `--log-level=error` and `--verbose` all keep the stream's message, and that `--quiet` still filters human output. |
| 5: signals | **PASS** | Tests cover: a result command that returns after SIGINT or SIGTERM gives `CLI.ABORTED` with 130 or 143 (JSON, human and Markdown); `runsUntilStopped` that returns or throws the abort gives `ok: true`; a session that throws the abort gives `ok: true`; a child killed by a signal keeps 130 with `CLI.CHILD_PROCESS_FAILED`; a cancelled prompt exits 3. Gaps that go beyond the AC's wording: F01 and F02. |
| 6: `--json`/`--format` on a server command is `CLI.INVALID_ARGUMENTS`, exit 2, human form on stderr | **PASS** | `refuseServerFormat` sets the human format and settles the error. Tests for `--json`, `--format json` and `--format=markdown` check exit 2, empty stdout, and the code and message on stderr. |
| 7: data lines as fields, escaped; strings unchanged; `printsDocument` | **PASS** | `dataLineText` and `escapeField` implement this. A test checks the exact output for every escaped character and for `null`, `undefined`, numbers and booleans. Others check a string line is written unchanged, a document is written raw, and fields from a document command are an internal error. The escaping is byte-for-byte the same as the ORM's and Composer's helpers (see "What looks solid"). |
| 8: maturity on commands (all three kinds) and flags, default GA, stated in terminal and Markdown help | **PASS** | `data-lines-maturity.test.ts` checks the GA defaults, the group row suffix, the line on a command's card, nothing shown for GA, the flag suffix, and Markdown help. |
| 9: `--help --json` command list | **PASS** | `command-list.test.ts` checks one bare envelope with `commandId: "help"`. It checks the full entry for a result command: every flag field, positionals, exit codes, `outputSchema` and maturity. It also checks each kind's declarations, shared flags listed once, and the list narrowed to a group, a command, a bare group or an unknown path. F03 is about the accuracy of `negatable`. |
| 10: JSON Schemas from arktype, held equal by a type test | **PASS** | `schemas.type-test.ts` checks equality both ways, with tests that must fail on a missing field. Snapshots pin the emitted schemas. F05: the emitted documents are not checked against real output. |
| 11: `CliErrorEnvelope` removed; `toEnvelope()` kept | **PASS** | `protocol.type-test.ts` has a `@ts-expect-error` on importing it. `protocol.test.ts` still tests `toEnvelope()`. No source refers to the type. |
| 12: `createTestCli` exposes the envelope | **PASS** | The `onEnvelope` hook sets `result.envelope`. Tests check it for a bare run, a stream, a human run (undefined) and a failing handler. |
| Documents: output conventions | **PASS** | JSON sections rewritten; `.result` example; the delegated child section; "missing values should be `null`" replaced with ADR 0008's rule. |
| Documents: error conventions | **PASS** | The nested envelope shape with example; ADR 0008's exit-code table; a cancelled prompt exits 3. |
| Documents: output names | **PASS** | `docs/reference/output-names.md` started with the envelope, diagnostic, next action, stream events and command list, and its field names match `schemas.ts`. (Its `negatable` definition shares the inaccuracy in F03.) |
| Documents: error reference | **PASS** | `CLI.ABORTED`, `CLI.INVALID_ARGUMENTS` and `CLI.INTERNAL_ERROR` updated, and `docsUrl` moved to `www.prisma.io/docs`. No new codes were added. |
| Documents: ADR 0008 amended | **PASS** | The amendment note and text cover `runsUntilStopped`, `printsDocument`, string lines during the move, default maturity, and command list details. |
| Release: 0.10.4 to 0.11.0, dev-only exceptions for both products | **PASS** | The engine is 0.11.0, the CLI and `prisma` depend on `workspace:0.11.0`, and the two exceptions are dev-only (see "What looks solid"). |
| Release: the pull request states that a CLI release is refused until the products require 0.11.0 | **NOT VERIFIED** | There is no pull request yet. The description must state this (and F04). |

### Summary

| Result | Count | ACs |
| --- | --- | --- |
| PASS | 18 | 1–12, the five document items, release version and exceptions |
| FAIL | 0 | |
| NOT VERIFIED | 1 | Release consequence in the pull request |
| WEAK | 0 | |
