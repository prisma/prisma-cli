# Code review: command levels at 8.0 (slice 8)

Range: `origin/main...f1649454` on branch `claude/project-toolchain-ga-levels-bfa556` (commits `31fd1e23`, `7a12cf10`, `f1649454`). No pull request yet.

Spec: `.drive/projects/project-toolchain/slices/8-ga-levels/proposal.md`, section "Decision (2026-12-17)". Supporting: ADR 0008 (amended here), `plan.md`, `AGENTS.md`. The repository has no `.drive/CODE-REVIEW.md`.

Pass: code review only (principal-engineer lens). The system-design pass and walkthrough were not run.

## Summary

The branch marks 27 of this repository's commands and the `deploy` wrapper as Preview, and adds a test that ties each command's level to whether the management API marks one of its operations experimental. The levels match the decision and the test works against the installed SDK; the weak point is the hand-written map of operations, which already leaves out result-producing calls and has nothing that keeps it in step with the code.

## What looks solid

- **The SDK parser is correct today and fails loudly when its input changes shape.** An independent parse of `@prisma/management-api-sdk` 1.110.0 (`index.d.ts`) found the same 132 operations and 84 experimental ones as the test's parser, and 84 is also the number of times the disclaimer appears in the file. If the generator changes indentation, drops the `paths` interface, or rewords the disclaimer everywhere, one of the two sets is empty and the first test fails. If the file moves, `readFileSync` throws at collection. No silent pass in those cases.
- **The test catches the common drift.** A new command of this repository with no map entry fails "lists the result operations of every command"; a typo or a removed SDK path fails "names only operations the SDK has"; an SDK update that changes an operation's stability fails the level check with a message naming the command and the level it should have.
- **The split between this repository's commands and the other products' is by object identity**, so the `deploy` wrapper (built here around Composer's command) counts as this repository's, and an ORM or Composer command that someone wraps here would fail the list test rather than be skipped.
- **The map matches what the code calls, at the level that matters.** The service commands go through `@prisma/compute-sdk` 0.53.0, whose `dist` calls `/v1/apps`, `/v1/apps/{appId}`, `/v1/apps/{appId}/deployments`, `/v1/apps/{appId}/promote` and `/v1/deployments/{deploymentId}/...`; those are the paths the map names, and all are experimental (and deprecated in favour of `/v1/services`). Every operation named for a GA command is stable in the SDK. No GA command of this repository calls `/v1/services`, `/v1/apps`, branches or environment variables outside the address lookup the decision excludes (checked by grepping `commands/project`, `postgres`, `bucket`, `auth`, `resources-shared` and the top-level commands). The `postgres` result's branch comes from the database record, not from the experimental branch lookup.
- **The compatibility check needs no recorded entries.** `npm view prisma dist-tags` shows `latest` and `next` at `8.0.0-rc.43`; `packages/cli/cli-breaks.json` records `lastRelease: 8.0.0-rc.43`; `compat-check-core.ts` (around line 172) reports "nothing to compare" for a release whose engine prints no command list. The check also treats a flag of a below-GA command as below GA (`cli-compat.ts`, around line 544), so Composer's flags spread into the Preview `deploy` wrapper are covered without their own levels.
- **No other test asserts these commands' help or level.** The only `maturity` references in `packages/cli/tests` are in the new test. `composer-mount`, `golden-rendering`, `deploy` and `result-schemas` test files pass on this branch (92 passed, 1 skipped). Help now prints the Preview notice and the group listings print "(Preview)", and nothing snapshots either.
- The `deferred.md` removal is backed: prisma/orm#31456 (the `meta` names) merged on 2026-12-17.

## Findings

### F01: the map leaves out operations that produce some Preview commands' results

- **Location:** `packages/cli/tests/command-levels.test.ts`, lines 17–90 (`RESULT_OPERATIONS`), with `packages/cli/src/commands/git/connect.ts` lines 259–281 and `packages/cli/src/commands/git/disconnect.ts` lines 73–99.
- **Issue:** the test's rule is "Preview exactly when one listed operation is experimental", so the map has to list every operation a result comes from. Several entries list one. `git connect` returns its result from `GET /v1/source-repositories` when the repository is already connected, and finds the installation through `GET /v1/scm-installations`; the map lists only `POST /v1/source-repositories`. `git disconnect` builds its whole result from `GET /v1/source-repositories`; the map lists only the `DELETE`. Other Preview entries are partial in the same way (`build logs` also reads `GET /v1/builds`; the `project env` commands with `--branch` read, and for `add` create, branches). Today this changes no level, because one experimental operation is enough. It goes wrong the day the platform marks the listed operation stable and leaves the unlisted one experimental: the test will then tell the next person to raise the command to GA, which promises a result that still rests on an experimental endpoint. That is the exact failure the decision exists to prevent, and the test would be the thing that causes it.
- **Suggestion:** list every operation that feeds the result for each entry (for the two `git` commands, add `GET /v1/source-repositories`; decide and record whether `GET /v1/scm-installations` is a lookup). Say in the test's header comment that an entry must list all result operations, not one representative, because the check is only as good as the most stable one listed.

### F02: nothing keeps the map in step when an existing command starts calling a new operation

- **Location:** `packages/cli/tests/command-levels.test.ts`, lines 1–7 and 17–90; `AGENTS.md`.
- **Issue:** the list test fires for a new command, but not when an existing GA command gains a call. Example: if `project show` later shows the project's services from `GET /v1/services`, its result rests on an experimental endpoint, the map still says `["GET /v1/projects"]`, and the test passes with the command still GA. After 8.0 that is a broken promise to scripts, and lowering the level then counts as a break the compatibility check refuses until the ORM's next major. The person making that change reads `AGENTS.md` and the command's own file; neither mentions the map.
- **Suggestion:** the cheapest fix is a short section in `AGENTS.md`, next to "Every Command Needs a Real-API Happy Path", saying that a command of this repository has the level of the operations its result comes from, that `tests/command-levels.test.ts` lists them, and that a change adding a platform call to a command updates its entry, with the reason (the platform serves one live API to every installed `prisma`). A stronger fix, declaring the operations on the command definition so the list lives next to the code, is a larger change; it is not needed for this branch.

### F03: the level check's failure message does not say what to do, and after 8.0 one of its demands conflicts with the compatibility check

- **Location:** `packages/cli/tests/command-levels.test.ts`, lines 147–160.
- **Issue:** the message is "`<command>: declares ga, should be preview`". The most likely trigger is a routine SDK update, made by someone with no context on this decision. Two cases need different actions: an operation became stable (raise the level; no break), or a stable operation became experimental or a GA command gained an experimental call (lowering after 8.0 is a break that `cli-breaks.json` must record, and the check refuses it for a GA command until the ORM's next major, per the deferred item). The message gives neither, so the cheapest response is to flip the level and see what CI says.
- **Suggestion:** have the failure text name the operations that decided the level and point at ADR 0008's section on levels, for example `service list: declares ga, should be preview (GET /v1/apps is experimental). See docs/architecture/adrs/0008-what-scripts-may-depend-on.md`. That is a few lines in the `flatMap`.

### F04: the proposal's status line is out of date

- **Location:** `.drive/projects/project-toolchain/slices/8-ga-levels/proposal.md`, line 3.
- **Issue:** it says "No command's level has been changed in code yet", but `f1649454` changes 28. A reader of the slice folder takes the status line first.
- **Suggestion:** say the levels and the test landed on this branch, and that Composer's levels and the policy page follow. Optionally note beside the "64 GA, 33 Preview" count that the 33 are 27 of group D, the `deploy` wrapper and Composer's other 5, so it reconciles with `plan.md`'s "38 GA and 28 Preview" for this repository.

### F05 (round 2): the parser sanity check now depends on `/v1/services` staying experimental

- **Location:** `packages/cli/tests/command-levels.test.ts`, the test "finds the SDK's operations and its experimental ones".
- **Issue:** it asserts `GET /v1/services` is experimental and `GET /v1/databases` is not. That catches a parser that marks everything or nothing experimental, which the old size check missed in one direction. But the expected change, the platform marking `/v1/services` stable, fails this test with a message that reads as "the parser is broken", next to the level check's correct demand to raise the service commands.
- **Suggestion:** keep `GET /v1/databases` as the known-stable anchor, and for the other side assert that the experimental set is non-empty and smaller than the full set. Or keep both anchors and say in the test name that they are stability facts of the platform to update when it changes.

### F06 (round 2): a level exception is never reported once it stops being needed

- **Location:** `packages/cli/tests/command-levels.test.ts`, `LEVEL_EXCEPTIONS` and the level check.
- **Issue:** an exception overrides the computed level. If the platform later undoes the change that made it necessary, the exception still matches and stays forever with a stale reason. `level` is also typed `string`, so a typo such as `"GA"` only shows as a confusing mismatch.
- **Suggestion:** fail when an exception's level equals the computed level ("exception no longer needed, remove it"), and type `level` as the engine's `Maturity`.

### F07 (round 2): the `project env` entries count a branch lookup, which the rule says not to

- **Location:** `packages/cli/tests/command-levels.test.ts`, the four `project env` entries.
- **Issue:** `GET /v1/projects/{projectId}/branches` is how `--branch <name>` finds the branch id, which ADR 0008 says does not count. Including it keeps these commands Preview even after `/v1/environment-variables` becomes stable. That is the cautious direction, so no promise is at risk, but it contradicts the rule the test header states. `POST .../branches` in `project env add` is different: it creates the branch, so it is a real effect.
- **Suggestion:** drop the `GET` from `update`, `list` and `delete` (keep it only if the result reports branch data read from it, and then say so), or record the choice in `LEVEL_EXCEPTIONS`-style prose in the header.

## Deferred (out of scope)

- **Composer's six commands declaring `preview`.** Lives in prisma/composer and its release; this repository cannot set them, and `deploy`'s wrapper already covers the one mounted here.
- **prisma/web `versioning-and-support.mdx`.** A separate repository; the plan row records it as to follow.
- **A recorded entry in `cli-breaks.json` if a release on engine 0.11.0 or later ships before this branch.** Not needed today (see "What looks solid"); the proposal already says what to do if that ordering changes. Worth a re-check of `npm view prisma dist-tags` just before merge.
- **Whether the address lookup on `postgres` and `bucket` commands should count.** A design question the decision settled; the code matches it. Routed to the system-design pass if anyone wants it reopened.

## Already addressed

Round 2 reviewed `f1649454..028dc3ea`. `command-levels.test.ts` passes at `028dc3ea` (4 tests). Round 3 reviewed `028dc3ea..ec8d79ec`; the test passes at `ec8d79ec` (5 tests). No new findings.

| Finding | Status | Commit | Evidence |
| --- | --- | --- | --- |
| F01 | Fixed | `028dc3ea` | `git connect` and `git disconnect` now list `GET /v1/source-repositories`; `build logs` lists `GET /v1/builds`; the `project env` entries list branches; the header says an entry lists every result operation. `GET /v1/scm-installations` is left out as a lookup, which holds: `git connect`'s result comes from the POST response or the existing source repository. New entries overreach in one place (F07). |
| F02 | Fixed | `028dc3ea` | New `AGENTS.md` section "A Command's Level Follows the Platform's Endpoints" gives the reason and says a change that adds a call updates the entry; its link anchor `#the-command-list-and-maturity` matches the ADR heading. |
| F03 | Fixed | `028dc3ea` | Failure text names the experimental operations (or the exception's reason) and points at ADR 0008's section. The conflict after 8.0 is handled by `LEVEL_EXCEPTIONS` plus a new ADR sentence: a GA command keeps GA and the platform's change is treated as the platform's break. New gaps in that mechanism: F06. |
| F04 | Fixed | `028dc3ea` | Proposal status line now says the levels and test are on this branch and reconciles 33 Preview as 28 here plus 5 of Composer's. |
| F05 | Fixed | `ec8d79ec` | The format check now asserts the experimental set is non-empty and smaller than the full set, so it no longer depends on any one endpoint staying experimental. |
| F06 | Fixed | `ec8d79ec` | New test "keeps only exceptions that are still needed" fails on an exception whose level the operations already give, or that names no command; `level` is typed `AnyCommand["maturity"]`. |
| F07 | Fixed | `ec8d79ec` | `project env update`, `list` and `delete` drop the branch lookup; `add` keeps `POST .../branches`, which creates a branch. |

## Acceptance-criteria verification

The spec's "Decision" and "What happens once you decide" sections are the criteria.

| AC | Verdict | Detail |
| --- | --- | --- |
| AC1: the ORM's commands are GA | **NOT VERIFIED** | Correct today by default: no ORM command declares a level and the engine defaults to `ga`. No test in this repository asserts it; the new test excludes the ORM's commands by design. The compatibility check would catch a lowered level once a release with a command list exists. Acceptable, since the ORM owns its levels. |
| AC2: a command of this repository is Preview exactly when an operation its result comes from is experimental | **WEAK** | Implementation: 27 commands plus the `deploy` wrapper declare `maturity: "preview"` (grep of `packages/cli/src`). Test: `makes a command Preview exactly when its result uses an experimental operation` compares each command's `maturity` with the map and the SDK, and passes. Weak because the map is hand-written and already omits result operations (F01) and has no link to the code (F02), so the test proves consistency with the map, not with what the commands call. |
| AC3: a command that calls no platform endpoint is GA | **PASS** | `init`, `skills`, `studio`, `telemetry`, `feedback` and the local `auth` commands map to `[]`; the test requires `ga` for them and they declare none. I checked `init` and `studio` imports: no management API client. |
| AC4: lookups that only resolve an id do not count | **PASS** | The `postgres` and `bucket` maps leave out the branch lookup in `lib/address/address.ts`; their results take branch data from the database or bucket record (`presenters/database.ts`), so the exclusion matches the decision. |
| AC5: the `deploy` wrapper is Preview | **PASS** | `src/commands/deploy/command.ts` line 23; the test sees it as this repository's command (identity filter) and requires `preview` via `POST /v1/apps/{appId}/deployments`, which is experimental. |
| AC6: no compatibility record is needed, because the last release prints no command list | **PASS** | `latest` is `8.0.0-rc.43`; `cli-breaks.json` names it with no breaks; `compat-check-core.ts` returns "nothing to compare" for an engine before the first one with a list. Holds only until a release on engine 0.11.0 or later ships (see Deferred). |
| AC7: an SDK update that marks an endpoint stable fails the test until its commands are GA | **PASS** | By construction of the level check; demonstrated by the parser matching the SDK's 84 disclaimers exactly. Subject to F01: a partly listed command would be pushed to GA too early. |
| AC8: ADR 0008 records the decision | **PASS** | New paragraph under the levels section and the amendment line; wording matches the proposal and the test's rule. |
| AC9: Composer's commands Preview; policy page updated | **NOT VERIFIED** | Other repositories; deferred. |

### Summary

| Result | Count | ACs |
| --- | --- | --- |
| PASS | 6 | AC3, AC4, AC5, AC6, AC7, AC8 |
| FAIL | 0 | |
| NOT VERIFIED | 2 | AC1, AC9 |
| WEAK | 1 | AC2 |

## What I ran

- `pnpm exec vitest run tests/command-levels.test.ts` (4 passed), and `tests/composer-mount.test.ts tests/golden-rendering.test.ts tests/deploy.test.ts tests/result-schemas.test.ts` (92 passed, 1 skipped), from `packages/cli`, through the machine's heavy-command lock.
- An independent parse of the SDK's `index.d.ts` to compare counts with the test's parser.
- Greps of `packages/cli/src` and `@prisma/compute-sdk`'s `dist` for every `/v1/` path called.
