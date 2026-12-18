# Code review: `claude/before-8-0-cli-fixes`

Range: `origin/main...HEAD`. Round 1 reviewed d21c00e6, e92ddd87, cbdf455f. Round 2 reviewed 834e85cd (`git diff HEAD~1..HEAD`). No PR yet. Spec: `spec.md` in this directory (inferred).

## Summary

The branch does what the spec asks: `studio` publishes a schema for its `{}` result, `telemetry status` prints its data line as escaped fields (engine 0.12.4), the conformance exceptions follow the engine bump, and `cli-breaks.json` records the five Composer `maturity-lowered` breaks in exactly the shape `compareCli` emits. One small test-helper fragility; no correctness problems found.

## What looks solid

- The five `cli-breaks.json` entries match `compareCli` exactly. I ran `compareCli` directly (script in `scratch/check-breaks.ts`, not committed) on the current `prisma` build's command list with this record:
  - unchanged commands (Composer 0.45.0): exit 0, no breaking findings, all five entries reported removable;
  - the five commands (and `deploy`, already Preview) set to `preview`: exit 0, all five findings `recorded`, nothing removable;
  - same, but compared against a later release (`8.0.0-rc.46`): exit 1, as the new paragraph in `docs/oss/release-automation.md` says ("must then be recorded again").
- Composer's change (prisma/composer#532, merged) sets command-level maturity only. Flags keep their own `ga` level (`execution/command-list.ts` does not inherit the command's level), so no flag-level `maturity-lowered` findings will appear beyond the five.
- `8.0.0-rc.45` is npm's `latest` and `next`, so `lastRelease` is right.
- Conformance exceptions match npm: `@prisma/orm-toolchain` 8.0.0-rc.29 and dev 8.0.1-dev.103, and `@prisma/composer-cli` 0.45.0 and dev 0.45.0-dev.5 all peer `@prisma/cli-engine` 0.12.2, covered by the 0.12.2 → 0.12.4 dev-channel entries. 0.12.3 is published, so the new 0.12.3 → 0.12.4 dev entries cover dev builds that move to it. All four are `channel: "dev"`, so a release with a 0.12.2 or 0.12.3 peer is still refused, as before. `applyExceptions` (substring match on both pins plus package) cannot let a 0.12.3 entry cover a 0.12.2 mismatch.
- Telemetry: the new test fails without the change (I restored `main`'s `commands.ts`, rebuilt the engine, and it failed on the expected line; then restored and rebuilt). Booleans in `DataField` print as before, so the other lines do not change. `readUserConfig` uses `existsSync` and swallows read errors, so the `C:\…` directory name in the test is safe on the Windows CI runner too.
- Studio: the new test goes through `printedResult`, which validates against the closed schema by `commandId`. I planted a required field in `StudioJson`; the test failed with `must have required property 'planted'`, so the schema check really runs for `studio`. The built schema (`dist/cli/studio-output.schema.json` in both packages) is `{ type: "object" }` plus a description, which passes the existing keyword and "accepts added fields" tests in `tests/result-schemas.test.ts`.
- `pnpm --filter @prisma/cli typecheck` and `biome check` on the changed files pass. `tests/result-schemas.test.ts` passes; `tests/studio.test.ts` passes except the two known macOS `configuredConnection` failures.

## Findings

### F02 — The new record test fails as soon as the record moves on, and does not say so

- **Location:** `packages/cli/tests/compat-check.test.ts` — the `describe("the repository's record")` block (about lines 283–316).
- **Issue:** the test reads the live `cli-breaks.json` and asserts `record.lastRelease` is `8.0.0-rc.45` and that every entry matches one of the five Composer commands (no "removable" line). The record is meant to change: after the next `prisma` release the docs say these entries stop applying and the next break replaces them, with a new `lastRelease`. Whoever makes that edit gets a failing test about Composer that they did not expect, with nothing in the test saying it is temporary or when to delete it. The check that the five entries match `compareCli` is worth having now; the hard-coded release is what makes it brittle.
- **Suggestion:** drop the `lastRelease` assertion, and either filter the record to entries whose subject is one of the five (so other future entries do not trip it), or add a one-line note in the test name or a comment saying it is removed with the entries, by the pull request that sets `lastRelease` past 8.0.0-rc.45.

## Deferred (out of scope)

- **Release coordination for engine 0.12.4.** Any ORM or Composer release that peers 0.12.3 (the ORM's dev build is moving there now) will still be refused for a `prisma` release once this merges; they must peer 0.12.4. Plan row 1 says so. This is coordination with the other repositories, not a change to this branch.

## Already addressed

| Finding | Fix | Commit |
| --- | --- | --- |
| F01: studio test's fake process kept one handler per event | `makeProcess` now keeps a `Set` per event, `off` removes by identity, `emit` calls every handler; `studio.test.ts` passes (except the two known macOS failures) | 834e85cd |

## Round 2 checks (834e85cd)

- `service logs` publishes `ServiceLogsJson` (`{}`). Planting a required field made `service-logs.test.ts` fail with `missingProperty`, so its existing `printedResult` call validates the schema. Restored afterwards.
- The compatibility check's advice for a removable entry now prints the entry's reason and says to keep it if it was recorded ahead of an unpinned change; tested in `compat-check.test.ts`. Exit code is unchanged (0).
- The new record test confirms, against the real command list, that the five entries match `compareCli` exactly (exit 0, nothing removable). See F02 for its brittleness.
- ADR 0004 now says one exception per product and per older engine version, which matches `conformance.ts`. `output-conventions.md` now lists `studio` and `service logs` as publishing a schema for `{}`, which matches the code.
- `compat-check.test.ts`, `service-logs.test.ts`, `studio.test.ts`, `result-schemas.test.ts`: all pass except the two known macOS `configuredConnection` failures. `@prisma/cli` typecheck and `biome check` on the changed files pass.

## Note on the worktree (round 1)

During this review the worktree had uncommitted changes I did not make (`service logs` result schema, `compat-check-core.ts`, `compat-check.test.ts`, ADR 0004, output conventions). They are outside the review range and were not reviewed. My test runs included them in the working tree; my temporary plants touched only `packages/cli-engine/src/telemetry/commands.ts` and `packages/cli/src/commands/studio/command.ts`, both restored with `git checkout` (engine rebuilt after).

## Acceptance-criteria verification

| AC | Verdict | Detail |
| --- | --- | --- |
| AC1: plan rows 8 and 1 accurate | **PASS** | Row 8 says the levels merged in #472, names the five commands and the rc.45 record, and that both pre-8.0 items landed; the proposal's "Must land before 8.0" paragraph says both are done. Row 1 adds 0.12.4 and moves the peer target to 0.12.4. Documentation, checked by reading. |
| AC2: `cli-breaks.json` matches `compareCli`; passes with Composer 0.45.0 | **PASS** | `lastRelease` 8.0.0-rc.45 (npm `latest`). Five entries with subject = command path, kind `maturity-lowered`, old `ga`, new `preview`, no `at`. Matching (`compareCli`: subject, kind, `at`, deep-equal old/new) confirmed by running `compareCli` directly: removable and exit 0 today; all `recorded` and exit 0 with the five lowered. No committed test pins these entries, which is acceptable for data the CI `check:compat` run reads. |
| AC3: `studio` publishes a schema; `--json` run stopped by SIGINT validates | **PASS** | `outputSchema: outputSchemaFor("studio")` asserted by identity. The test runs real `studio --json`, emits SIGINT, expects exit 130 and `{}`, and `printedResult` validates against the closed schema (shown by a planted required field failing). Keyword and open-object rules hold via `tests/result-schemas.test.ts`, which passes. |
| AC4: `telemetry status` escapes `\` in the config path | **PASS** | Lines are now `DataField[]`, escaped by the engine's `dataLineText` (backslash, tab, newline, CR). Test asserts the escaped path on the `config file` line, and fails against `main`'s code. Tab/newline/CR rely on the engine's shared escaping, tested elsewhere. |
| AC5: engine 0.12.4, consumers pinned, exceptions cover real peers, no release refused less | **PASS** | `@prisma/cli-engine` 0.12.4; `@prisma/cli` and `prisma` depend on `workspace:0.12.4`; lockfile updated. Peers checked on npm (above). All exceptions are dev-channel only. |
| AC6: docs updated | **PASS** | `output-conventions.md` says `studio` publishes a schema for `{}`; `release-automation.md` describes recording a product break ahead of the pin move, which matches the simulated behaviour, including the case of an intervening release. |

### Summary

| Result | Count | ACs |
| --- | --- | --- |
| PASS | 6 | AC1, AC2, AC3, AC4, AC5, AC6 |

Round 2: verdicts unchanged. AC2 now also has a committed test (`compat-check.test.ts`, "the repository's record"); AC6 also covers the `service logs` wording.
| FAIL | 0 | |
| NOT VERIFIED | 0 | |
| WEAK | 0 | |
