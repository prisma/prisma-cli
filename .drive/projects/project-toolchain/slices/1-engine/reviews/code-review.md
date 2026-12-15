# Code review: slice 1, engine and conventions

Lens: principal engineer (failure modes, operability, blast radius). Range: `origin/main...HEAD`, branch `lovelace-53/interface-design`, no pull request yet. Spec: `../spec.md`. Design record: `docs/architecture/adrs/0008-what-scripts-may-depend-on.md`. Also read: `AGENTS.md`, `packages/cli-engine/AGENTS.md`, ADR 0004. The repository has no `.drive/CODE-REVIEW.md`.

**Round 3** reviews `0cd5c9d6`. It read `git diff 3a747411..HEAD` (commits `a0847143`, `47dcf632`, `75203c77`, `0cd5c9d6`) as new work.

- `47dcf632` on its own left the command list inconsistent: the code left out `promisedEvents` when a command promised none, while its tests and its schema snapshot required the field. `0cd5c9d6` makes the field always present (`[]` when empty), and code, tests, schema and output names now agree.
- I ran these test files on the tip through the lock, on Node 26: `tests/schemas.test.ts`, `tests/command-list.test.ts` and `tests/data-lines-maturity.test.ts` in the engine (50 passed), and `tests/auth.test.ts` and `tests/git.test.ts` in the CLI (75 passed).
- I ran the engine package's own `tsc --noEmit` (exit 0). This is what checks `schemas.type-test.ts` and `protocol.type-test.ts`. Vitest's type check only includes `*.test-d.ts` files, so round 1 was wrong to say vitest runs these type tests. The package's `test` script runs `typecheck`, so CI still covers them.
- `dist/` had been rebuilt after the last source change. Its `schemas.js` contains no `import` and no `require`.

**Round 2** reviewed `3a747411`. It read `git diff 32371d25..HEAD` (commits `95e8bb68`, `0657f80b`, `4965d700`, `3a747411`) as new work, and checked the whole range's acceptance criteria again. Round 1 reviewed `32371d25`.

Checks run (single files, through the machine lock, on Node 26):

- Round 1: `tests/output-forms.test.ts`, `tests/schemas.test.ts`. 57 tests passed.
- Round 2: `tests/output-forms.test.ts`, `tests/schemas.test.ts`, `tests/command-list.test.ts`, `tests/spawn.test.ts`. 150 tests passed, no type errors. `schemas.test.ts` reads the schema files from `dist/`. `dist/` had been built from the current source: `dist/schemas.js` is newer than `src/schemas.ts`.

## Summary

The round 1 fixes do what we decided, and each has a test that asserts the behaviour, not just the code path.

- **Signals:** the force exit uses the code the run settled, and the envelope's `exitCode` now always matches the process's exit code.
- **Failures after a signal:** they settle the same way whatever was thrown.
- **Boolean flags:** plain boolean flags refuse `--no-`, and a test checks that the parser and the command list agree.
- **Schemas:** they ship as JSON files, and real output is validated against those files with Ajv (draft 2020-12).

After round 3, the only open item is F04, which goes in the pull request text. F08 is fixed: the build writes the `./schemas` module as plain data, from the same documents as the JSON files, so the two cannot differ and importing the subpath loads no code. Round 3's new behaviour is checked and adds no finding:

- **`promisedEvents`:** a command that does not stream cannot declare it (this is a construction error). The command list always prints it, and `auth login` and `git connect` declare `["endpoint"]`.
- **Help wording:** each maturity level now has its own line on the command's card.

## What looks solid

- **The envelope and the process always end with the same exit code.** `emitErrored` and `completedEnvelope` set both from one value. The force exit now passes the settled code to `runtime.exit` (`engine.ts`), so a second signal can no longer change it after the envelope is written. `spawn.test.ts` checks this with a test that reads the envelope from stdout and compares it with the exit code.
- **Failures after a signal settle by one rule.**
  - A result command reports `CLI.ABORTED` with exit 130 or 143, and keeps the original failure in `diagnostics`. This holds whether the failure was thrown as a structured error, returned with `notOk`, or thrown as a plain error (which is kept as `CLI.INTERNAL_ERROR`).
  - A session command, or one declared `runsUntilStopped`, reports its own error with `ok: false`, still with exit 130 or 143.
  - `stoppedEarly` and `stoppedExitCode` in `settlement.ts` both read `state.deliveredSignal` and `state.runsUntilStopped`, so the two rules cannot disagree. Every case has a test in `output-forms.test.ts`.
- **The parser and the command list agree on `--no-`.** Plain boolean flags and the shared `--json`, `--verbose`, `--quiet` and `--yes` now set `withNegated: false`. The new test tries `--no-<flag>` on every boolean flag in the list and requires the parser to accept it exactly when the list says `negatable`. So the two cannot drift apart again.
  - Products that rely on `--no-`: I checked the compiled ORM rc.28 and Composer 0.43.0. The only `--no-` form they use is `--no-advance-ref`, and that is its own flag (`noAdvanceRef`), not a negation, so nothing breaks.
  - This repository: the `--no-` forms used here (`--no-browser`, `--no-postinstall`, `--no-interactive`, `--no-color`) are all flags that are still negatable.
- **The shipped schema files are what readers get, and they are checked against real output.**
  - `write-schema-files.mjs` writes the four documents into `dist/schemas/`, and `package.json` exports them.
  - `schemas.test.ts` loads the files through the package's exports and validates real runs with Ajv's draft 2020-12 validator: completed and errored envelopes, every stream line, and the command list. It also checks the rejection cases, and that each file equals the exported value.
  - `dist` is in `files`, so the JSON ships in the package.
- **Errors from an older engine copy are still read.** `diagnosticOf` uses `toDiagnostic()` when the error has it and falls back to `toEnvelope()` when it does not. A test covers each case with a foreign error object.
- All of round 1's "What looks solid" still holds: the output form is decided before parsing, definitions from older engine copies get defaults, data-line escaping is byte-for-byte the same as the ORM's and Composer's helpers, the conformance exceptions are dev-only, and the CLI test migration weakened no assertions. The round 2 commits change none of this.

## Findings

### F04 (open): until Composer releases, `prisma dev --json` and Ctrl-C behave differently on dev builds

**Location:** `packages/cli/src/cli.ts` (`dev: composerCommandFamily.commands.dev`); `packages/cli/scripts/conformance.ts`.

**Issue:** No change since round 1. We decided this belongs in the pull request text, and the pull request is not open yet. `@prisma/composer-cli@0.43.0` does not declare `runsUntilStopped`. So on engine 0.11.0, during the dev-channel window, `prisma dev --json`:

- prints no stream, so its URLs never reach a script while it runs;
- prints one bare envelope only after it stops;
- on Ctrl-C, reports `ok: false`, `CLI.ABORTED`, exit 130.

**Suggestion:** In the pull request's consequences, next to the release refusal, say this about dev builds. Also name Composer's `dev` declaring `runsUntilStopped: true` as part of the Composer release that removes the exception.

### F08 (fixed in round 3; see Already addressed): the `./schemas` JavaScript values could differ from the shipped JSON files in a reader's install

Kept as found in round 2:

**Location:** `packages/cli-engine/src/exports/schemas.ts`; `packages/cli-engine/scripts/write-schema-files.mjs`; `packages/cli-engine/package.json` (`"arktype": "^2.2.7"`).

**Issue:**

- The JSON files are written once, at build time, from this repository's locked arktype. That part of round 1's F05 is fixed.
- The exported values (`envelopeSchema` and the other three) are still computed when the module is imported, by calling `toJsonSchema()` on whatever arktype version the reader's install resolves within `^2.2.7`.
- The test "the file is the exported document" proves the two are equal only with this repository's lockfile.
- So in a reader's install, `@prisma/cli-engine/schemas` and `@prisma/cli-engine/schemas/envelope.schema.json` can describe slightly different schemas, and the slice 2 compatibility check could compare values that no published file contains.
- Importing the subpath also still loads arktype at run time, which the values no longer need.

**Suggestion:** Generate the values from the files, so the two are the same by construction. For example, `write-schema-files.mjs` could also write a small `dist/schemas.js` that exports the parsed JSON, or the exports module could import the four JSON files. Then `./schemas` loads no arktype. Pinning arktype exactly would also work, but it ties every reader's install to one arktype version.

## Deferred (out of scope)

- **Results that are not objects, or that hold `null`.** Each command's own result is changed in slices 3 to 5.
- **Data reported only in events by result commands.** Listed in `.drive/projects/project-toolchain/deferred.md` for slice 3.
- **Refusing string data lines from commands that do not print a document.** The spec puts this in a later engine release.
- **Composer's `dev` declaring `runsUntilStopped`.** That change belongs in Composer's repository. F04 covers what this pull request says about it.

## Already addressed

| Finding | What changed | Commit |
| --- | --- | --- |
| F01: after a second signal, the process exit code could differ from the envelope's `exitCode` | The force exit calls `runtime.exit` with the settled code. Tests: two signals during a child exit with the child's settled code (0), and a session stopped by SIGINT then SIGTERM exits with the envelope's `exitCode`. | `95e8bb68` |
| F02: a failure after a signal settled differently depending on its type | `settleBug` checks `stoppedEarly`. Plain throws and `notOk` after a signal settle `CLI.ABORTED` with the failure in `diagnostics`. Session and `runsUntilStopped` commands keep their own error with exit 130 or 143 through `stoppedExitCode`. Six tests in `output-forms.test.ts` ("a failure after a signal"). Documented in ADR 0008, error conventions, output conventions and the error reference. | `95e8bb68`, `4965d700` |
| F03: the command list said plain booleans had no `--no-` form, but the parser accepted it | `withNegated: false` for `flag.boolean` and for shared `--json`, `--verbose`, `--quiet` and `--yes`. A test checks that the parser and `negatable` agree for every boolean flag. Documented in the help standard, style guide, command principles and output names. | `95e8bb68`, `4965d700` |
| F05: the published JSON Schema documents were never checked against real output; schema text depended on the reader's arktype | The schemas ship as JSON files built from the locked arktype. Real output is validated against the files with Ajv 2020. The rest of this finding (the JavaScript values) is now F08. | `95e8bb68` |
| F06: no test checked envelope `exitCode` equals the process's code on non-zero paths other than 2 | Tests for a failing child (7), a cancelled prompt (3), an internal error (1) and a declared code (4), plus the signal tests above. | `95e8bb68` |
| F07: a second signal ends the run with no envelope, undocumented | Documented in ADR 0008's stream rules, error conventions and output conventions. | `4965d700` |
| F08: the `./schemas` values could differ from the shipped JSON files | `write-schema-files.mjs` builds the arktype-generated schemas once, at build time (from `src/schema-source.ts`). It writes them as the four `.schema.json` files and as `dist/schemas.js`, a module of the same data. It then deletes the arktype build. The subpath's types are the hand-written `src/exports/schemas.d.ts`. Tests check that the subpath module contains no `import` and that each file equals the exported value. | `47dcf632` |
| F04: dev-build behaviour of Composer's `dev` | Not yet. It goes in the pull request text, which is not open. | (open) |

New in the round 2 commits, checked and with no finding:

- the command list's `path`, `id` and group `path` are renamed to `commandPath`, `commandId` and `groupPath`;
- a command's `kind`, and a flag's and a positional's `type`, are open sets in the schema, with the type test widened to match;
- `outputSchema` now names a JSON Schema file;
- `toDiagnostic()` is added, and `toEnvelope()` is deprecated.

No code in `packages/cli` or the e2e tests reads the renamed fields.

## Acceptance-criteria verification

| AC | Verdict | Detail |
| --- | --- | --- |
| 1: a result command prints one bare envelope; failures before the handler and runs that reach no command print a bare envelope | **PASS** | No change in round 2. Tests in `output-forms.test.ts` check stdout is one line, and that a failed need, an unknown flag, a malformed statement flag, an unknown command, a retired path, `--config=` and `--version --json` each print a bare errored envelope. |
| 2: `streams`, `runsUntilStopped` and session commands stream, from `start` to `result` | **PASS** | No change. Tests check the exact lines of a stream, a session, `runsUntilStopped`, and that a usage error on a streaming command is still a stream. |
| 3: envelope fields and key order; `{}` for undefined or null results, including session and child-status settlements | **PASS** | No change. Tests check key order, `{}` for undefined and null results, child status and sessions. |
| 4: log level never changes JSON | **PASS** | No change. `--quiet`, `--log-level=error` and `--verbose` keep stream events. |
| 5: signals | **PASS** | Round 1's tests, plus round 2's tests that settle failures after a signal (all three kinds of command; structured, `notOk` and plain throws), and the force-exit code matching the envelope. |
| 6: `--json`/`--format` on a server command is a usage error on stderr | **PASS** | No change. |
| 7: data lines as fields, escaped; strings unchanged; `printsDocument` | **PASS** | No change. Escaping matches the products' helpers exactly. |
| 8: maturity on commands and flags, stated in help | **PASS** | Since round 3, each level has its own line on the card: Early Access and Preview "may change or be removed in any release", and Release Candidate "no breaking change is expected, but one is still possible before this command is GA". The help standard's table states the same lines, and `data-lines-maturity.test.ts` tests the Release Candidate line. |
| 9: `--help --json` command list | **PASS** | The fields are renamed (`commandPath`, `commandId`, `groupPath`), and the tests assert the new names and full entries. `negatable` now matches the parser (F03 test). Every field the AC lists is present. Round 3 adds `promisedEvents`, which is always present and tested, including `[]` when a command promises none. |
| 10: JSON Schemas from arktype, held equal by a type test | **PASS** | The type test now compares against wire types with open `kind`/`type`, and still fails on a missing field. Schemas ship as files and are validated against real output with Ajv. Since round 3, the `./schemas` values are written from the same documents (F08 fixed). The type test is checked by the package's `tsc --noEmit`, which passes. |
| 11: `CliErrorEnvelope` removed; `toEnvelope()` kept | **PASS** | `toEnvelope()` is kept and deprecated. `toDiagnostic()` is added. Settlement reads either, with a test for each. |
| 12: `createTestCli` exposes the envelope | **PASS** | No change. |
| Documents: output conventions | **PASS** | Updated for signals, the second signal, why a command streams, open sets, schema files and renamed fields. |
| Documents: error conventions | **PASS** | The exit-code table covers failures after a signal, and says the envelope's `exitCode` is always the process's. |
| Documents: output names | **PASS** | Renamed fields, open sets, and `negatable` corrected. |
| Documents: error reference | **PASS** | `CLI.ABORTED` and `CLI.INTERNAL_ERROR` describe failures after a signal. |
| Documents: ADR 0008 amended | **PASS** | A second amendment covers streaming reasons, schema files, output-form changes as breaking, open sets in the command list, a stopped command's result, the second signal, and maturity's relation to the ORM's scale. |
| Release: 0.10.4 to 0.11.0, dev-only exceptions for both products | **PASS** | No change. |
| Release: the pull request states that a CLI release is refused until the products require 0.11.0 | **NOT VERIFIED** | There is no pull request yet. The description must state this, and F04. |

### Summary

| Result | Count | ACs |
| --- | --- | --- |
| PASS | 18 | 1–12, the five document items, release version and exceptions |
| FAIL | 0 | |
| NOT VERIFIED | 1 | Release consequence in the pull request |
| WEAK | 0 | |
