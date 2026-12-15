# Review: prisma/prisma-cli#453, `project show`'s Windows path in its data line

Branch `pippi-32/windows-path-data-lines`, range `origin/main...HEAD` (one commit, `b3d30c16`), which changes only `packages/cli/tests/project.test.ts`. This covers both lenses (system design and code), in one short file.

## The change

After #452, `project show` gives its data lines as fields, and the engine escapes each field. The `local repo` line carries the working folder. On Windows that is a path like `C:\Users\…`, and it is now printed with each `\` doubled. The two tests that built the expected line from the raw `cwd` failed on `test (windows-latest)` on `main` (run 49509902786). The fix makes both tests expect `cwd` with each `\` doubled.

## Is the escaped output right?

Yes. This is the intended behaviour, not a bug in the code.

- ADR 0008 (line 117) says the engine escapes tab, newline, carriage return and backslash "in every field".
- `docs/product/output-conventions.md` (line 116) says the same: "it escapes a backslash as `\\`".
- A script reading the line unescapes each field and gets the real path back.
- Leaving paths unescaped would bring back the problem the rule exists to prevent: a field that cannot be read back exactly.
- The human view still shows the path as it is, via `shortenHomePath`.

## Does it cover both failures?

Yes. The failing run reports exactly two failed tests, both in `tests/project.test.ts`:

- "shows the bound project for a pinned directory"
- "treats an unlinked directory as a success with setup next actions"

The fix changes the expected `local repo` line in exactly those two tests. Every other test file in the Windows CLI run passed (78 of 79 files; 1,609 tests). On Linux and macOS, `cwd` has no backslash, so the expectation there is unchanged.

## Other tests that put a path in a data line

I searched the test files for stdout expectations built from a value (`\t${…}`). Two more put a path in a data line:

- `packages/cli/tests/telemetry.test.ts` line 81: `config file\t${configPath}`.
- `packages/cli-engine/tests/telemetry-commands.test.ts` line 91: `config file\t${configPath()}`.

Both pass on Windows today, because `telemetry status` still returns string lines, which the engine writes unescaped. `deferred.md` lists moving it to fields for the next engine release. When that happens, both tests will fail on Windows in the same way. I found no other path-bearing stdout expectation in `packages/cli/tests`.

## Findings

### F01: the deferred `telemetry status` change will break two tests on Windows

- **Location:** `.drive/projects/project-toolchain/deferred.md`, "Found while building slice 3"; the two telemetry tests above.
- **Issue:** the deferred item does not say that its two tests put the config path in a data line. Whoever moves `telemetry status` to fields will see the same Windows failure this pull request fixes, after the change merges.
- **Suggestion:** add one sentence to the deferred item: when `telemetry status` returns fields, its tests' `config file` lines must expect the path escaped, as #453 does for `project show`.

### F02 (minor): the test restates the escaping rule by hand

- **Location:** `packages/cli/tests/project.test.ts` lines 370 and 402.
- **Issue:** `cwd.replaceAll("\\", "\\\\")` escapes only backslashes. That covers a Windows path, which cannot hold a tab or newline, so it is correct here. But it copies part of the engine's rule into the test.
- **Suggestion:** optional. If the engine exports `dataLineText` (or a field escaper) to tests, use `dataLineText(["local repo", cwd])`, so the expectation follows the engine's one definition. Otherwise leave it as it is.

## Verdict

The fix is correct and complete for the failures on `main`. F01 is a one-line note in a planning document. F02 is optional. Neither blocks the merge.
