# Slice 3b code review: results follow ADR 0008

Principal-engineer pass of `/drive-code-review` (§ 4 only). Round 3.

- Branch: `pippi-32/results-follow-adr-0008`, range `origin/main...HEAD`, HEAD d477fb70 (fetched 2026-12-15).
- Round 1 reviewed up to b375ca8e. Round 2 read `git diff b375ca8e..6526ab94` (the fixes and the design pass's renames) and re-checked the whole range against the acceptance criteria. Round 3 read `git diff 6526ab94..d477fb70`: F13's fix, `auth logout`'s `workspaces`, `init`'s `skillsSync` step, and output-names wording.
- Test files run in round 3, each alone under the machine lock: `auth`, `init`, `service-show`, `skills-sync`, `project`. All pass (336 tests).
- Expectation sources: `../spec.md` (decisions 1 to 7, 3b's paragraph), `../audit.md` ("Changed fields (3b)"), ADR 0008 (`docs/architecture/adrs/0008-what-scripts-may-depend-on.md`, rule 2 amended in this branch), `docs/reference/output-names.md`, `AGENTS.md`.
- Test files run in round 2, each alone under the machine lock: `printed-result`, `without-nulls`, `project`, `service-version-rollback`, `service-version-promote`, `service-domain`, `auth`, `build`, `feedback`, `git`, `service-delete`, `bucket`, `postgres`, `service-create`, `service-list`. All pass (550 tests).

## Summary

Every round-1 finding is fixed, and the design pass's renames (`link`, `client`, `trigger`, `errorLines`, `defaultRegion`, the branch object with `role`, the `project env` scope) are applied in the code, in the tests, in output names and in the changed-fields list. Round 3's changes are correct: `auth logout` prints `workspaces: [{id}]`, `init` prints its skills step as `skillsSync`, both are in output names and the changed-fields list, and neither is read by create-prisma (checked against its `origin/main`). F13 is fixed. One trivial item remains: a new test's name describes a case it does not set up.

## What looks solid

- **The JSON boundary is explicit.** Commands keep their working types and convert in one serializer per command family. Human output and data lines read the working types, so a JSON rename cannot change a human card. Where the branch's type changed for human code too (`branch: string` → `ServiceBranch`), every human use reads `.name`, and the type checker would catch a miss.
- **Values come from the SDK's return values.** `removeApp` returns `versionsDeleted` from `destroyApp`'s `deletedDeploymentIds`; `promoteDeployment` returns `liveUrl` from `promote`'s `appEndpointDomain`, which compute-sdk 0.53.0 types as a non-null string. The progress callbacks only report events again.
- **`printedResult`** parses stdout as a script does, handles both one envelope and a stream, and fails on any `null` the test does not name. It has its own tests, and the three recorded exceptions (`auth whoami`, `project show`'s `project`, `auth workspace use`'s `workspace.name`) are written in output names and in the helper's comment.
- **create-prisma's readers.** `auth workspace use` writes `workspace.name: null` when unknown, which create-prisma's `PrismaWorkspaceSchema` requires; `whoami` is untouched; `project show` keeps `project: null`. The renames create-prisma will meet (`auth workspace list`) are listed for slice 6.
- **The branch-scope role.** `envScopeOutput` writes `role: "preview"` for a branch scope; `controllers/app-env.ts` refuses a production branch for branch scope (`PROJECT.ENV_BRANCH_SCOPE_IS_PRODUCTION`), so the constant is true.
- **Engine untouched.** No file under `packages/cli-engine` in the range.

## Findings

### F14 — A `skills sync` test is named for a case it does not set up

- **Location:** `packages/cli/tests/skills-sync.test.ts`, "prints no null in --json, where a pruned copy names no package" (added in bfb877be).
- **Issue:** The fixture installs one package and syncs; nothing is pruned, and no copy lacks a package, so `library: null` (the field the name points at) never occurs. The test does check that `skills sync --json` prints no `null`, which is what F13 asked for. But a reader trusts the name and believes the pruned-without-package path is covered.
- **Suggestion:** Rename it to "prints no null in --json" or seed a copy whose stamp names no package (as the `skills list` orphan tests do) and assert `pruned[0]` has no `library`.

## Deferred (out of scope)

- **Exit code for `service domain wait` timing out.** Engine 0.11.0 gives every failure exit 2; adding failure codes is an engine change, held for the next engine release by decision 6. Recorded in `deferred.md`.
- **Named result types for 3c.** Many serializers return inferred object types, and some fields carry their doc comment inside the object literal (`changed` in `serializeServiceCreate`, `serializeRunState`, `serializeDomainAdd`). A schema generator that reads type declarations may not see them. 3c chooses the generator and the type each command exports.
- **Recording breaks in `cli-breaks.json`.** It measures from `8.0.0-rc.43`, which prints no command list, and no command declares an `outputSchema` until 3c, so the check has nothing to compare yet. The changed-fields list is the input for when it does.

## Already addressed

| Finding | What was wrong | Fixed in |
| --- | --- | --- |
| F01 | `auth workspace use` left out `workspace.name`, breaking create-prisma; the list called it unchanged | 6526ab94: `name: null` kept, recorded as the third exception in output names and the list |
| F02 | `project env` named a branch with flat fields and kept `envMap` | 6526ab94: scope is `{kind: "branch", branch{id, name, role}}` in `scope` and each variable; `target` removed; tested on stdout |
| F03 | `git connect`/`disconnect` fields made optional with no change in output | 6526ab94: required again; the list says unchanged |
| F04 | `liveUrl`, `versionsDeleted` read from untyped progress callbacks | 6526ab94: from the provider's return values |
| F05 | Already-live `promote`/`rollback` `liveUrl` untested | 6526ab94: one `--json` test each, asserting `liveUrl`, `changed: false` and the diagnostic |
| F06 | No test that printed JSON holds no `null` | 6526ab94: `printedResult` in nearly every `--json` test (three left: F13) |
| F07 | Changed-fields list incomplete | 6526ab94: rewritten as the net change per command; checked against the diff, complete |
| F08 | Flat credentials with no recorded reason | 6526ab94: reason in the list's "Decisions kept"; names in output names |
| F09 | API-owned sets as closed unions | 6526ab94: key `role`, DNS record `condition`/`type`, git `builder`/`installation.status` typed `string` with known values |
| F10 | `withoutNulls` turned a `Date` into `{}` | 6526ab94: walks only arrays and plain objects; tested with `Date` and `URL` |
| F11 | Misplaced doc comments in `release.ts` | 6526ab94: the interfaces are gone |
| F12 | Doc comments said `null` where `--json` leaves the field out | 6526ab94: reworded in `init`, `skills` status and sync types |
| F13 | `project list`, `service show`, `skills sync` `--json` tests skipped the no-`null` check | bfb877be: `printedResult` in all three; `service show` has a new test with no live version, asserting `liveVersion` and `liveUrl` absent |

## Acceptance-criteria verification

The spec's 3b acceptance: every `--json` result follows ADR 0008 rules 1 to 8, with decisions 3, 5, 6 and 7; data reported only in events moves into results; declared exit codes where a script acts differently; `output-names.md` lists every name the results use.

| AC | Verdict | Detail |
| --- | --- | --- |
| Rule 1: a result is an object | **PASS** | Every `json:` returns an object; lists are `{context, items, count}`. Asserted by the shape tests in `branch`, `bucket`, `postgres`, `project`, `service-list`, `service-version-list`, `build`. |
| Rule 2: no sentences; no echo of input | **PASS** | `recoveryCommands` removed from `project show` and asserted absent; `project env list` items carry the variable, not `"KEY (source)"`. The platform's text for people (`errorMessage`, `failureReason`, `dnsDetail`, `heldBy.message`) stays under rule 2 as amended in this branch, marked not promised. `build logs` `errorLines` and `feedback` `client` are recorded as data. |
| Rule 3: one concept, one name, listed in output names | **PASS** | A branch is `branch{id, name, role}` in `service` commands (including `domain`) and in the `project env` scope (asserted in `project.test.ts` on stdout and in `service-domain.test.ts`). Each name the results use has an entry in output names, including `scope`, `link`, `trigger`, `errorLines`, `client`, `defaultRegion`, `changed` for promote and rollback. |
| Rule 4: one kind of value per field | **PASS** | `isDefault` replaces `status: "default"` (asserted); `context.*` are always objects; `region` (where a resource runs) and `defaultRegion` (a project's default) are distinct names. |
| Rule 5: no `null`, except the three recorded | **PASS** | Serializers map nullable fields to absent; `withoutNulls` covers `init`, `skills`, `feedback`. `printedResult` fails on any unnamed `null` in the printed result and runs in the `--json` test of every command of this repository, including `auth logout`'s new `workspaces` and `init`'s `skillsSync`. The exceptions are asserted with `allowNull` (`project show`) or by `whoami`'s unchanged tests. |
| Rule 6: fixed sets named; API-owned sets open (decision 5) | **PASS** | `changed` replaces `existing`/`alreadyInState`; API-owned sets are `string` with known values in doc comments. Closed sets left are this CLI's own (`link.status`, scope `kind`, branch `role` as output names records). Openness in schemas is 3c's to check. |
| Rule 7: one result type per command | **PASS** | `project env add`/`update` print `variables[]` with or without `--file` (asserted); `project show` has one shape, `setup` only when unlinked (asserted both ways); `project delete`/`transfer` print one `link` shape for every outcome (asserted). |
| Rule 8: findings in `diagnostics` | **PASS** | Already-live `promote`/`rollback` report `SERVICE.VERSION_ALREADY_LIVE` as a diagnostic, asserted in the new tests; `build logs` `errorLines` are log content, recorded as such. |
| Data from events moves into results | **PASS** | `liveUrl` on `promote` and `rollback`, both paths asserted; `versionsDeleted` from `destroyApp`'s return (asserted `2`); `domain.id` and `waitedMs` on `domain wait` (asserted). |
| Declared exit codes where a script acts differently | **NOT VERIFIED** (deferred) | Not possible on engine 0.11.0; recorded in `deferred.md`. `skills list`'s proposed code withdrawn, with the reason, in the list's "Decisions kept". |
| Decision 3: create-prisma's readers | **PASS** | Checked against create-prisma `origin/main` (d69a101): `whoami`, `project show` and `auth workspace use` keep the `null`s its parser requires; `project list` keeps `items[].id`/`name`; `auth workspace list`'s renames are marked **create-prisma** in the list for slice 6. |
| Decision 6: engine untouched | **PASS** | No file under `packages/cli-engine` in the range. |
| Decision 7: review notes | **PASS** | `changed` settled with `action` separate; `context.project` for lists and `project` for single resources, in output names; `errorMessage`, `feedback` `client`, `previousName` decided under rule 2; `source` one concept with per-command values. |
| `output-names.md` lists every name used | **PASS** | Compared each serializer's fields with the "Command results" table; every name is listed, with the commands that use it. |
| Changed-fields list complete and true | **PASS** | Compared with `git diff origin/main...HEAD` per command; every rename, removal and newly absent field appears, and the create-prisma marks match create-prisma's parsers. |

### Summary

| Result | Count | ACs |
| --- | --- | --- |
| PASS | 14 | Rules 1 to 8; events into results; decisions 3, 6, 7; output names; changed-fields list |
| FAIL | 0 | — |
| NOT VERIFIED | 1 | Declared exit codes (deferred to the engine) |
| WEAK | 0 | — |
