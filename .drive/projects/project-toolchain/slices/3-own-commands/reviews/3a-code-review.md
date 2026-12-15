# Code review: slice 3a, data lines as fields

Branch `pippi-32/data-lines-as-fields`, range `origin/main...HEAD` (`4ad7a2c6`, `0466a677`, `5287ed57`). There is no pull request yet. Spec: `.drive/projects/project-toolchain/slices/3-own-commands/spec.md`, decision 1, part 3a. I read the working copy, which has an uncommitted edit naming the two document commands. Lens: principal engineer (output changes, completeness, what keeps the invariant true later).

## Summary

The conversion is complete and mechanical. Every `stdout` presentation in `packages/cli` that prints data lines now returns field arrays. The only exceptions are the two commands that now declare `printsDocument`, and both are right to. Existing stdout tests were not touched and still pass, so output for ordinary values is unchanged. The `bucket key create` quoting is sound for its real values, but it changes output for more characters than the spec's sentence allows. Three small findings remain.

## What looks solid

- **Every site is converted.** I listed every `stdout:` in `packages/cli/src`. Each one returns one of:
  - `noDataLines(...)`;
  - `fieldLines(...)`, which now returns `[label, value]` pairs;
  - row arrays (`string[][]` builders such as `variableStdoutRows`, `bucketStdoutRows` and `syncedRows`);
  - single-field lines (`[[id]]`);
  - string lines, only in the two `printsDocument` commands.
  No `row.join("\t")` remains. Each row variable was `.join`ed before, so it is an array, and the compiler would reject a `.join` on a string.
- **Existing stdout tests are unchanged.**
  - `git diff --numstat` for `packages/cli/tests` shows 55 and 43 lines added and none removed: only new `describe` blocks appended to `bucket.test.ts` and `project.test.ts`.
  - The existing assertions compare the rendered text (`presented.presentation.stdout`), so they would catch any change for ordinary values.
- **New tests prove the escaping.** In `project.test.ts`, a name holding a tab, newline and backslash is escaped in a list, in a show and in a one-value line.
- **New tests prove the dotenv block reads back.** In `bucket.test.ts`, a secret holding a backslash, tab and newline round-trips through the `dotenv` parser and through `sh`'s `.`. So do `it's` and `a'b\c$d` through `sh`.
- **The two `printsDocument` declarations are right.**
  - `build logs` prints the build's log lines as they are. Escaping a tab or backslash in a log would corrupt it, and they are not tab-separated records.
  - `bucket key create` prints `KEY=value` lines for `.env` or a shell, not records.
  - The engine enforces the declaration: `dataLines` in `command-context.ts` throws if a document command returns a field line.
- **Ordinary dotenv output is unchanged.** `PLAIN` (`[\w@%+=:,./-]`) leaves the real values bare: an `https://` endpoint, an alphanumeric access key id, a base64-style secret (`+`, `/`, `=`), and an S3-style bucket name. The test asserts the endpoint, key id and bucket lines exactly.
- **Test runs.** These test files pass, each run alone through the lock: data-lines, project, bucket, build, branch, postgres, auth, whoami, service-list, service-domain, service-version-list, service-version-show, service-show, service-open, service-create, service-domain-wait, skills-sync, golden-rendering.

## Findings

### F01: the spec's "no output change" sentence is not true for `bucket key create`

- **Location:** `.drive/projects/project-toolchain/slices/3-own-commands/spec.md`, decision 1, 3a; `packages/cli/src/commands/bucket/key-create.ts` lines 23–37.
- **Issue:** the spec says "No output changes unless a value contains a tab, newline, carriage return or backslash." `dotenvLine` quotes any value outside `PLAIN`, so a value with a space, `#`, `$`, `~`, `!`, `*`, `?`, `&`, `;` or a quote is now printed differently. The quoting is right: each of those characters is misread by a dotenv parser (`#` starts a comment), by a shell (`$`, a leading `~`, a space), or by both. No real S3 value today contains one. But the spec promises more than the code does, and a reader checking the pull request against it will find the gap.
- **Suggestion:** state the exception in the spec: `bucket key create` quotes any value a dotenv parser or a shell would misread. Its ordinary values (endpoint, key id, base64 secret, bucket name) are unchanged.

### F02: a value holding both `'` and `\` reads back differently in a dotenv parser

- **Location:** `packages/cli/src/commands/bucket/key-create.ts` lines 26–37.
- **Issue:** a value containing `'` goes in double quotes, escaped for a shell. The doc comment says a dotenv parser "keeps those backslashes". That is true, but it is not the whole effect. I ran the `dotenv` package on `a'b\nc` (a backslash followed by `n`): it reads back as `a'b\` plus a real newline plus `c`, not just with an extra backslash. `a'b\c` reads back as `a'b\\c`. A user who puts the block in `.env` gets a different secret from the one the API issued, with no warning. The comment's reason, that no S3 credential needs these characters, holds for today's secrets, so the practical risk is low.
- **Suggestion:** either make the comment say what really happens (backslashes are doubled, and `\n` becomes a newline), or refuse to print such a value as a document line. Refusing would mean printing the value only in `--json` and saying so in a diagnostic. With either choice, add the `'` plus `\` case to the dotenv round-trip test, so the behaviour is pinned.

### F03: nothing stops a new command from returning a string data line

- **Location:** `packages/cli-engine/src/presentation.ts` line 84 (`DataLine = string | readonly DataField[]`); `packages/cli/tests/data-lines.test.ts`.
- **Issue:** the spec's invariant for 3a is that every `stdout` presentation outside a document returns fields. The type still accepts a string line, which the engine writes unescaped. Only the engine's doc comment marks it deprecated. The next command added to `packages/cli` with `stdout: () => [\`${a}\t${b}\`]` compiles, passes review if nobody remembers, and reintroduces the unescaped tab.
- **Suggestion:** `data-lines.test.ts` already parses every `stdout` in this package's source. Extend it to fail when a `stdout` returns a string line, for example a template literal or a string array, in a command that does not declare `printsDocument`. Removing the string form from the type is an engine change, so it belongs with the next engine release (see Deferred).

### F04: `plan.md` names a pull request that does not exist

- **Location:** `.drive/projects/project-toolchain/plan.md`, slice 3's row.
- **Issue:** the row says "3a merged in prisma/prisma-cli#452". `gh pr view 452` finds no pull request with that number. It is a guess at the number this pull request will get. If another pull request opens first, the plan points at the wrong one.
- **Suggestion:** fill in the real number once the pull request is opened, before it is marked ready.

## Deferred (out of scope)

- **`telemetry status` still returns string data lines.** These are the engine's own commands. Changing them is an engine change, and an engine change would force the ORM and Composer to release again. `deferred.md` records this, with the reason, so it waits for the next engine release. The same release can drop the string form from `DataLine` (see F03).
- **The compatibility check will see `printsDocument` changing.** Slice 2 treats a change to `printsDocument` as breaking. No release has a command list yet, so the check has nothing to compare and passes. If a release with a command list ships before 3a merges, the check will name these two commands and the break must be recorded then. The check fails closed, so nothing slips through.

## Already addressed

None. This is the first review round.

## Acceptance-criteria verification

| AC | Verdict | Detail |
| --- | --- | --- |
| Every `stdout` presentation in `packages/cli` returns field arrays the engine escapes | **PASS** | All `stdout:` sites listed and read (see "What looks solid"). The only string lines are the two `printsDocument` commands, and the engine checks that pairing at run time. The new `project.test.ts` cases assert escaped output for a list, a show and a one-value line. |
| `fieldLines` returns fields and the `row.join("\t")` sites go | **PASS** | `fieldLines` returns `string[][]`. A search finds no `.join("\t")` in any `stdout`. |
| `build logs` and `bucket key create` declare `printsDocument` | **PASS** | Both declare it. Their output is a log and a dotenv block, not records. The bucket test asserts the exact lines. No test asserts `build logs`' declaration, but the engine would throw if it returned fields. |
| The dotenv block reads back through a dotenv parser and a shell | **PASS** | The tests round-trip through `dotenv` and `sh`. The `'` plus `\` case reads back differently in `dotenv` and is not tested (F02). |
| No output change for values without tab, newline, carriage return or backslash | **PASS** with an exception | The existing stdout tests are unedited and pass. The exception is `bucket key create`, whose quoting covers more characters than the spec names (F01). Its real values are unchanged, and the test asserts that. |

### Summary

| Result | Count | ACs |
| --- | --- | --- |
| PASS | 5 | all five, the last with the F01 exception |
| FAIL | 0 | |
| NOT VERIFIED | 0 | |
| WEAK | 0 | |
