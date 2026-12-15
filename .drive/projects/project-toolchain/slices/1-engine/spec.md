# Slice 1: Engine and conventions

Part of the project's second half, the `prisma` tool's interface (see `../../plan.md`). The design is [ADR 0008](../../../../../docs/architecture/adrs/0008-what-scripts-may-depend-on.md). Its purpose is fixed: a script that calls a `prisma` command and reads its output keeps working across every 8.x release. Its mechanism is our best effort and open to challenge on evidence; where this slice finds it wrong, it amends the ADR and says why in the pull request.

## Outcome

Every rule in ADR 0008 that the engine can keep once, for every command, is kept by `@prisma/cli-engine`, released as 0.11.0. The conventions documents say what the engine does. Product commands change only where the engine change forces it.

## What the engine does after this slice

1. **One envelope for a result command.** A result command (`defineCommand`) not declared as streaming prints exactly one JSON object under `--json`: the envelope, on one line, no event lines. A failure before its handler runs (usage error, failed need, unknown flag on it) prints the same bare envelope. Errors that route to no command (unknown command, `--version`, a retired path) print a bare envelope too.
2. **Streams.** `defineCommand({ streams: true })` keeps the event stream. `defineCommand({ runsUntilStopped: true })` is a result command that runs until stopped (Composer's `dev`); it streams. Session commands stream. A stream's first line is a `start` event carrying `formatVersion`; its last is the `result` event with the key `envelope`.
3. **Envelope fields.** Both envelopes carry `formatVersion: 1` and `exitCode`. Key order: `formatVersion`, `ok`, `commandId`, `exitCode`, `result` or `error`, `diagnostics`, `nextActions`. An `undefined` or `null` result becomes `{}`, including session and child-status settlements.
4. **Log level.** `--quiet`, `--verbose` and `--log-level` never change JSON output.
5. **Signals.** A result command stopped by SIGINT or SIGTERM reports `ok: false`, `CLI.ABORTED`, exit 130 or 143, even if its handler caught the signal and returned. A session command or a `runsUntilStopped` command stopped that way reports `ok: true` with 130 or 143, also when its handler threw the abort. A child-status settlement keeps the child's code. A cancelled prompt keeps exit 3.
6. **Server commands.** `--json` or `--format` on a server command is `CLI.INVALID_ARGUMENTS`, exit 2, in human form on stderr, since stdout belongs to the protocol client.
7. **Data lines.** A `stdout` presentation may return a line as an array of fields; the engine escapes backslash, tab, newline and carriage return in each field (`\\`, `\t`, `\n`, `\r`), writes an absent field (`undefined`, `null`) as empty, and joins with tabs. A line given as a string is written unchanged: the ORM and Composer return strings they have already escaped with their own `dataLine` helpers, so the engine must not escape them again. A command that prints a document raw declares `printsDocument: true`; its lines must be strings. Migration: slices 3 to 5 move every command to field arrays and drop the products' helpers; a later engine release then refuses string lines from a command that does not print a document.
8. **Maturity.** Commands (all three kinds) and flags take `maturity: "ga" | "rc" | "preview" | "ea"`, default `"ga"`. Help states the level when it is below GA, for the command and for each flag, in terminal and Markdown help.
9. **Command list.** `prisma --help --json` prints one envelope (`commandId: "help"`) whose result lists commands as data; on a group or a command, only that part. Per command: path, kind, flags (name, type, values, default, alias, optional, repeated, maturity), positionals, declared exit codes, whether it streams, runs until stopped, starts a child, prints a document, its result schema's entrypoint (a new optional `outputSchema` declaration), and its maturity. The shared flags are listed once, not per command. Help text (summaries, briefs) may be included and is marked not promised.
10. **JSON Schemas.** `@prisma/cli-engine/schemas` exports JSON Schemas for the envelope, the stream event, the diagnostic and the command list, generated from arktype definitions that a type test holds equal to the TypeScript interfaces.
11. **`CliErrorEnvelope`** is no longer exported from `@prisma/cli-engine/protocol`. `CliStructuredError.toEnvelope()` stays: it is how a structured error from another engine copy is recognised and read.
12. **Testing.** `createTestCli` runs expose the run's envelope directly, so tests do not depend on the output form.

## Documents

- `docs/product/output-conventions.md`: JSON sections, delegated child processes, the `.envelope.result` example, and "missing values should be `null`" corrected to ADR 0008.
- `docs/product/error-conventions.md`: the JSON error shape is the nested envelope; the exit-code list is ADR 0008's table (a cancelled prompt exits 3, not 130).
- `docs/reference/output-names.md` started with the engine's own names.
- `docs/reference/error-reference.md` in step with any code added.
- ADR 0008 amended where this slice decided something it did not say (`runsUntilStopped`, `printsDocument`, string data lines during migration, default maturity).

## Release

Engine 0.10.4 to 0.11.0 (breaking, pre-1.0 minor). The pull request records dev-channel exceptions for `@prisma/orm-toolchain` and `@prisma/composer-cli` in `packages/cli/scripts/conformance.ts`, as ADR 0004 says. Consequence to state in the pull request: once merged, a CLI release is refused until the ORM and Composer publish releases that require engine 0.11.0.

## Out of scope

Each command's own result (slices 3 to 5), the CI compatibility check (slice 2), and which commands are GA (slice 8).

## Done when

- Each numbered behaviour above has a test in `packages/cli-engine/tests` written before its implementation.
- Touched engine test files, engine typecheck and lint pass locally; the CLI test files that change pass locally or in CI.
- Documents corrected; `/drive-code-review` findings fixed; pull request open with Auto-fix on.

## Dispatch plan

Sequential, one persistent implementer.

1. **Output forms.** Outcome: items 1 to 6 and 12 hold, with tests. Builds on: the engine today. Hands to: settlement and reporting that emit bare envelopes and streams by declaration.
2. **Data lines, maturity, schema entrypoint.** Outcome: items 7 and 8, and the `outputSchema` declaration, with tests. Hands to: definitions carrying every field the command list reports.
3. **Command list and schemas.** Outcome: items 9 to 11, with tests. Hands to: a complete engine 0.11.0.
4. **This repository's consumers.** Outcome: engine version bump with conformance exceptions; the CLI's tests, e2e harness and any source that reads frames use the new forms. Hands to: a branch whose CLI tests pass on the new engine.
5. **Documents.** Outcome: the documents above corrected and started, the ADR amended.
