# Code review: slice 2, compatibility check

Branch `pippi-32/compat-check`, range `origin/main...HEAD` (commits `adb8d8f7`, `4301e288`; no pull request yet). Spec: `.drive/projects/project-toolchain/slices/2-compat-check/spec.md`, with ADR 0008's "What is compatible" and "The check". Lens: principal engineer (failure modes, false passes and false failures, operability).

## Summary

The comparison is well separated, readable and mostly correct, and the CI job is wired the same way as the repository's other jobs. But the check can pass silently in several situations it promises to catch: a last release whose `--help --json` fails is treated as "nothing to compare", the schema walker skips some comparisons, and a closed set that is marked open on the same change passes. It also fails on a new event kind, which the ADR calls compatible.

## What looks solid

- The comparison is a pure function over two gathered sides (`compareCli`), with the npm and process work kept in the script. That makes the rules testable over hand-built lists, and reusable by the ORM and Composer as the spec intends.
- Change kinds are listed once, split into breaking and compatible. A record entry must name a kind that fails the check, and must give a reason; `parseBreakRecord` rejects anything else.
- A record entry matches on command, kind and `at` exactly, so an entry for one flag cannot excuse another (tested).
- What the walker cannot compare becomes `schema-needs-manual-check` and fails the run, so most unknown shapes fail closed.
- A shared flag removed once is reported once, not once per command, and a flag that moved into the shared flags is not reported as removed.
- The script runs the release with `--ignore-scripts`, a stripped environment and an empty working folder; in CI the scratch folder is `runner.temp`, outside the checkout. The job pins every action to the same commit SHAs as the other jobs and sets `persist-credentials: false`.
- Exit codes 0 / 1 / 2 are documented at the top of the script.
- I ran `tests/cli-compat.test.ts` (73 tests, all pass) and the script itself: against npm it prints that `prisma@8.0.0-rc.43` has no command list and exits 0 (about 27 seconds, mostly the npm install); against a saved baseline with one extra command it reports the removed command and exits 1; with an invalid record it exits 2.

## Findings

### F01: a last release whose `--help --json` fails counts as "nothing to compare", and the check passes

- **Location:** `packages/cli/scripts/compat-check.ts` lines 113–122, 199–205, 229–254.
- **Issue:** `helpJson` returns whatever stdout a failed process printed (non-zero exit, crash, or the 60-second timeout). `commandListFrom` then finds no list, `gatherSide` returns `undefined`, and `main` prints "released before @prisma/cli-engine 0.11.0 … nothing to compare" and exits 0. That message is a guess: the script never checks the engine version. Once a release with a command list exists, anything that stops the release's bin from printing it in CI makes the check pass on every pull request without comparing anything. Plausible causes: the release needs something its install scripts set up (the script installs with `--ignore-scripts`), it needs an environment variable the stripped environment drops, or it runs slower than 60 seconds on a busy runner. Nobody would notice, because a pass looks the same as a real pass.
- **Suggestion:** decide "nothing to compare" from a fact, not from a missing list. Read the installed release's `@prisma/cli-engine` version (resolve `@prisma/cli-engine/package.json` from the installed `prisma`) and pass only when it is below 0.11.0. Otherwise, if the bin exited non-zero, timed out, or printed no list, throw `CheckCannotRun` (exit 2) with its stderr. Add a test for both branches.

### F02: the schema walker skips some comparisons silently

- **Location:** `packages/cli-conformance/src/checks/schema-compat.ts` lines 97, 113–116, 168–180, 358–371.
- **Issue:** design item 4 says anything the comparison cannot compare is reported, "not silently passed". Three shapes break that promise. I confirmed each with a throwaway test (`wip/code-review-probe/probe.test.ts`, not committed); each returned no findings:
  1. **The `$ref` pair is remembered when only one side is a `$ref`.** `alreadyCompared` keys on `oldRef|newRef`, using an empty string for an inline side. When the old schema uses `$ref: "#/$defs/D"` at two places and the new schema inlines both (which a generator does when a shape stops being shared), the second place is skipped. In my test the property `x` was removed at the second place and nothing was reported.
  2. **Keywords the walker does not handle are compared only at the surface.** `allOf`, `not`, `prefixItems`, `if`/`then` and the like are compared with `deepEqual`. When they contain a `$ref` whose definition changed, the `$ref` strings are equal and the change passes. In my test, a property was removed from a definition referenced only through `allOf`, and nothing was reported. Zod's JSON Schema output uses `allOf` for intersections.
  3. **A node with `anyOf`/`oneOf` ignores every keyword next to it.** `compareNode` sends any union straight to `compareUnions`, so `properties`, `required`, `type`, `pattern` and the rest of the keywords on that node are never compared. In my test, removing a required property that sat next to an `anyOf`, and changing a `pattern` next to an `anyOf`, both passed.
  The engine's four schemas use no `$ref` or `allOf` today, and only `$schema` sits next to their root `anyOf`, so nothing is missed yet. But result schemas from slices 3 to 5 come from other packages' generators, and the check is what is meant to catch a break in them.
- **Suggestion:**
  1. Remember a pair only when both sides are `$ref`s, or replace the global set with a guard that tracks only the `$ref` pairs on the current path (enough to stop recursion), so a pair is compared once per place.
  2. For a keyword the walker does not handle, compare its value after resolving `$ref`s, or report it for a manual check whenever it contains a `$ref` and the two sides' `$defs` differ.
  3. For a union node, compare the other keywords on that node too (run `compareShape` on the node without `anyOf`/`oneOf`, or report a manual check when they differ).
  Add the three cases to `cli-compat.test.ts`.

### F03: a closed set turned into an open set in the same change passes

- **Location:** `packages/cli-conformance/src/checks/schema-compat.ts` lines 207–215, 411–415.
- **Issue:** `compareValueSets` asks whether the *new* node is marked open. `description` is ignored as help text, so a change that adds "An open set" to the description and adds a value passes with no finding (confirmed by test). A reader that relied on the old closed set breaks, which is exactly the ADR's "adding a value to a closed set".
- **Suggestion:** ask `isOpenSet(oldNode)`. Report a closed set becoming open as `schema-value-added` (breaking) even when no value is added yet.

### F04: a new event kind fails the check, though the ADR calls it compatible

- **Location:** `packages/cli-conformance/src/checks/schema-compat.ts` lines 312–319; `stream-event.schema.json` in the engine.
- **Issue:** ADR 0008's "What is compatible" lists "a new event kind" as compatible: a reader of a stream must skip kinds it does not know. `stream-event.schema.json` is a root `anyOf` whose variants are told apart by `kind` (`kind="progress"`, `kind="status"`, …). Adding an event kind adds a variant, which `compareUnions` reports as `schema-variant-added`, a breaking kind. Every engine release that adds an event will fail the check until someone records a break that is not a break. A record entry that excuses something compatible also teaches reviewers to wave entries through.
- **Suggestion:** let a union say that it may grow, and honour it in `compareUnions`. The simplest form matches the existing convention: the open-set marker in the `anyOf` node's description, which the engine adds to the stream-event schema. Add a test that a new variant of a union marked open is compatible.

### F05: a new flag on a command below GA is held to the GA rules

- **Location:** `packages/cli-conformance/src/checks/cli-compat.ts` lines 541–558.
- **Issue:** for flags that are new, `compareFlagLists` sets `flagBelowGa: false` and ignores `commandBelowGa`. So a new required flag on a `preview` command is reported as `breaking` (confirmed by test). Design item 5 says a command below GA may change in any way. While every command reports GA this has no effect, but it fails the first below-GA command that gains a required flag.
- **Suggestion:** `flagBelowGa: commandBelowGa` for new flags. Add a test.

### F06: a positional that stops being variadic is not reported

- **Location:** `packages/cli-conformance/src/checks/cli-compat.ts` lines 718–748.
- **Issue:** `comparePositional` reports a positional *made* variadic, but not the reverse. `prisma x a b c` stops working when `a` becomes a single argument, which the check passes (confirmed by test). This is the positional form of `flag-no-longer-repeatable`, which the check already treats as breaking.
- **Suggestion:** add `positional-no-longer-variadic` to the breaking kinds, with a test. Add it to the spec's list in design item 3.

### F07: failures other than `CheckCannotRun` exit 1, the code for an unrecorded break

- **Location:** `packages/cli/scripts/compat-check.ts` lines 81–87, 154–160, 166–169, 184–187, 102–107.
- **Issue:** the top-level `catch` rethrows anything that is not `CheckCannotRun`, so Node exits 1. That covers an unreadable or invalid `--baseline` file (confirmed: a missing baseline exits 1), npm printing something that is not JSON for `dist-tags`, a missing `package.json` in the install, and a failed `--write-current`. The script's own header says 1 means "an unrecorded break". Anyone or anything reading the exit code, including a later wrapper in the ORM or Composer, cannot tell "you broke a script" from "the check broke".
- **Suggestion:** set `process.exitCode = 2` for every error in the top-level `catch` (print the message, and the stack for unexpected ones), or wrap those reads in `CheckCannotRun`.

### F08: the spec still says the release pull request empties `cli-breaks.json`

- **Location:** `.drive/projects/project-toolchain/slices/2-compat-check/spec.md`, design item 6 and the third "Done when" item.
- **Issue:** the implementation chose a different mechanism: the record names the release it is measured from (`since`), and its entries stop applying once a later release is out. The ADR and `release-automation.md` describe that mechanism and give the reason (the release pull request still compares with the release before it, so emptying the record would make the release pull request fail). The change is sound, but the spec was not updated, so the spec's acceptance criterion now contradicts the docs.
- **Suggestion:** update spec item 6 and the "Done when" line to describe `since` and why it was chosen. Record the change in the pull request description as a departure from the design.

### F09: the `since` mechanism can leave every later pull request failing after a release

- **Location:** `packages/cli-conformance/src/checks/cli-compat.ts` lines 228–229; `docs/oss/release-automation.md`, "Releasing".
- **Issue:** the repository has no merge queue, and `pull_request` checks are not re-run when `main` or npm changes. Take a pull request that records a break against release N and passes. Release N+1 is then published, and after that the pull request merges with its old green check. `main` now contains a break against N+1, and its record entry (`since: N`) no longer applies. Every pull request opened after that fails `CLI Compatibility` on a break its author did not make, until someone notices and moves the entry to `since: N+1`. The same happens to the automated `product-versions/...` pull request when a product release breaks a command: no one adds the entry, so it fails. That is intended, but the release steps do not say that a person must add the entry.
- **Suggestion:** at the least, say both in `release-automation.md`: how to recover (set `since` to the new release and re-add the entry for the break already on `main`), and that a product-version pull request that breaks a command needs entries added by hand. A stronger fix is to make the failure message say when the break is already on `main` (compare `main`'s build too) so the author of an unrelated pull request knows it is not theirs. A merge queue would remove the cause.

### F10: when npm is slow or down, every pull request is blocked, with no retry

- **Location:** `packages/cli/scripts/compat-check.ts` lines 166–183, 277–291.
- **Issue:** once the check is required, one failed `npm view` (2-minute timeout) or `npm install` (10-minute timeout) fails the required check for every pull request open at the time, with exit 2 and the raw npm error. Failing closed is the right default, but a single registry hiccup costs every open pull request a manual re-run, and the message does not say that this was the registry, not a break.
- **Suggestion:** retry `npm view` and `npm install` once after a short wait, and word the exit-2 message so it clearly says the last release could not be fetched and the job can be re-run.

### F11: engine schemas missing from the last release are skipped silently

- **Location:** `packages/cli/scripts/compat-check.ts` lines 207–220; `packages/cli-conformance/src/checks/cli-compat.ts` lines 498–512.
- **Issue:** `readSchema` returns `undefined` for any file it cannot resolve or parse, and `compareEngineSchemas` only walks the files the old side has. If the release's schema files cannot be read (an exports change, a broken publish, `@prisma/cli-engine` resolved to the wrong copy), the engine schemas are not compared at all, with no message. The current side is safe: a missing file there is reported as `schema-removed`.
- **Suggestion:** once the release has a command list, treat a missing engine schema on the old side as `CheckCannotRun` (exit 2), or as a manual-check finding.

### F12: the script's own logic has no tests

- **Location:** `packages/cli/scripts/compat-check.ts`.
- **Issue:** `commandListFrom` (envelope or streamed `result` event), the "nothing to compare" branch, the mapping to exit codes and the `--baseline` / `--write-current` options are covered only by manual runs. F01 and F07 are both in this untested code. The second "Done when" item ("against a fixture baseline produces the expected findings") has no repeatable evidence.
- **Suggestion:** move `commandListFrom` and the decision "compare, nothing to compare, or cannot run" into `@repo/cli-conformance` as pure functions with tests, or add a test that runs the script against a small fake bin and a committed baseline fixture.

### F13: an unknown maturity level counts as below GA

- **Location:** `packages/cli-conformance/src/checks/cli-compat.ts` lines 276, 316–351, 525.
- **Issue:** `maturity !== "ga"` treats a missing value, or a level this package does not know, as below GA, so every change to that command passes (confirmed by test with a missing `maturity`). `MATURITY_ORDER[unknown]` is `undefined`, so a lowered level is not reported either. The engine always emits one of the four levels today, so this is about a future engine adding a level. It fails open in a check whose job is to fail closed.
- **Suggestion:** treat an unknown or missing level as GA. Alternatively, reject the command list as one the check cannot read (exit 2).

## Deferred (out of scope)

- **Adding `CLI Compatibility` to the `main` ruleset's required checks.** It is a repository setting changed after merge, and `plan.md` already tracks it.
- **Reusing the `Test` job's build instead of building `prisma` again in the new job.** It would save a build per pull request, but it changes the shape of two jobs and how they cache. That is a CI cost question for the workflow as a whole, not for this slice.

## Already addressed

None. This is the first review round.

## Acceptance-criteria verification

| AC | Verdict | Detail |
| --- | --- | --- |
| Design 1: the command list, the four engine schemas and each `outputSchema` are compared with the last release | **PASS** | `gatherSide` reads `--help --json`, the four schema files through `@prisma/cli-engine/schemas/*` (exported by the engine), and each `outputSchema` by its specifier. My `--write-current` run saved 97 commands and all four engine schemas. Test "the engine's schemas are compared, under their file name" asserts engine-schema findings. Gap: a missing schema on the old side is skipped silently (F11). |
| Design 2: last release = highest under `latest`/`next`; a release with no command list passes with a message | **WEAK** | `highestRelease` is tested (higher tag, numeric pre-release order, release above its pre-releases, no tags). My run against npm picked `8.0.0-rc.43` and printed "nothing to compare", exit 0. But the "no list" branch fires for any failure of the release's bin, not only for a release before engine 0.11.0 (F01), and no test covers it (F12). |
| Design 3: breaking changes in the command list | **PASS** | Read the tests in "the command list", "flags" and "positional arguments": each listed rule has a case asserting `breaking`, and the allowed opposite asserts `compatible` (command removed or added, kind and output-form fields, `promisedEvents`, exit codes, maturity, `outputSchema` removed or renamed, flag removed, alias, type, default, value set, made required, new required, arity, repetition, negation, positional removed, moved, made required or variadic, new required). Missing: a positional that stops being variadic (F06). |
| Design 4: breaking changes in a schema; anything not comparable is reported, never passed silently | **FAIL** | Tests cover removed property, type change, required changes, closed set gaining a value, `const`, open set, items, variants, `$ref` into `$defs`, recursion, and unknown keywords. But three shapes pass silently (F02), a closed set made open passes (F03), and a new event kind fails, against the ADR (F04). |
| Design 5: below GA may change in any way, reported without failing | **FAIL** | The "below GA" tests pass and assert `below-ga` status and exit 0. But a new flag on a below-GA command is reported as `breaking` (F05), and an unknown level counts as below GA (F13). |
| Design 6: the record; a recorded break passes; an unmatched entry is removable; the release pull request empties it | **FAIL** (spec text) | The record parts pass: tests "a recorded break passes, and says why", "an entry for another flag does not excuse the break", "an entry that matches no break is removable, and does not fail". The release step differs: the code uses `since` instead of emptying, tested by "a record written against an earlier release no longer applies". The design is sound; the spec is out of date (F08). There is also a gap after a release (F09). |
| Design 7: a required job in `pr-quality.yml` after building; logic in `@repo/cli-conformance` with tests; script in `packages/cli/scripts/` | **PASS** | The job `compat` ("CLI Compatibility") builds with `turbo run build --filter=prisma` and runs `pnpm check:compat`. Actions are pinned by SHA, as `.github/workflows/AGENTS.md` requires. The logic is exported as `@repo/cli-conformance/cli-compat`, and the script is `packages/cli/scripts/compat-check.ts`. Making the check required in the ruleset happens after merge; `plan.md` records it. |
| Design 8: output gives command, change, old and new values, status, and a summary with counts | **PASS** | The test "renderCompat names the command, the change, old and new values, and counts" asserts those lines. I saw the same format in my baseline run. |
| Done 1: unit tests cover each rule, written before the code | **WEAK** | The test file covers most rules (above). The order cannot be checked, because tests and code landed in one commit. The rules the code gets wrong (F02 to F06) have no test, and the script has none (F12). |
| Done 2: the script reports "nothing to compare" against npm today, and expected findings against a fixture baseline | **PASS** (manual) | I ran both. Against npm: the "nothing to compare" message, exit 0. Against a baseline saved with `--write-current` plus one extra command: a `command-removed` break, exit 1. No fixture or test is committed, so this cannot be repeated without doing it by hand (F12). |
| Done 3: CI job in `pr-quality.yml`; `release-automation.md` says the release pull request empties `cli-breaks.json` | **FAIL** (spec text) | The job is present. `release-automation.md` says the opposite: the record does not need emptying, because of `since`. The docs match the code; the criterion is stale (F08). |
| Done 4: ADR 0008's "The check" says how it works (record file, below-GA rule, first release with a list) | **PASS** | The new paragraph covers the last release, what is read, the below-GA rule, `cli-breaks.json` with `since`, manual-check changes and the first release with a list. It also changes the default-GA sentence to say the default is held to GA. |
| Done 5: `plan.md` shows slice 1 merged and slice 2's state | **PASS** | Slice 1: "Merged in prisma/prisma-cli#449 on 2026-12-15". Slice 2: "Built, in review", with the ruleset follow-up. |

### Summary

| Result | Count | ACs |
| --- | --- | --- |
| PASS | 7 | Design 1, Design 3, Design 7, Design 8, Done 2, Done 4, Done 5 |
| FAIL | 4 | Design 4, Design 5, Design 6 (spec text), Done 3 (spec text) |
| NOT VERIFIED | 0 | |
| WEAK | 2 | Design 2, Done 1 |
