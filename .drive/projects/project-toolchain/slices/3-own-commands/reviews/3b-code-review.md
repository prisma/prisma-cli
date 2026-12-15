# Slice 3b code review: results follow ADR 0008

Principal-engineer pass of `/drive-code-review` (§ 4 only).

- Branch: `pippi-32/results-follow-adr-0008`, range `origin/main...HEAD` (fetched 2026-12-15; the branch is one commit behind `origin/main`, #453, which does not touch these files).
- Commits: 58108cbf, 6101d133, b375ca8e (code), plus docs and Drive commits.
- Expectation sources: `../spec.md` (decisions 1 to 7, 3b's paragraph), `../audit.md` (its "Changed fields (3b)" section), ADR 0008 (`docs/architecture/adrs/0008-what-scripts-may-depend-on.md`), `docs/reference/output-names.md`, `AGENTS.md`.
- Test files run (each alone, under the machine lock): `without-nulls`, `auth`, `service-domain-wait`, `service-delete`, `service-version-promote`. All pass.

## Summary

The branch moves every `--json` result of this repository's commands to the list and single-resource shapes in output names, leaves out absent values, and moves `liveUrl`, `versionsDeleted`, `domain.id` and `waitedMs` from events into results. The work is sound and the engine is untouched. Two things need fixing before merge: `auth workspace use` now leaves out `workspace.name`, which create-prisma's parser requires, while the changed-fields list says that field is unchanged; and the `project env` results still name a branch with flat `branchName`/`branchId`/`branchRole` fields and an `envMap`, against rule 3.

## What looks solid

- **The JSON boundary is explicit.** Commands keep their working types (with `null` for "not known") and convert in one serializer per command family (`service/output.ts`, `presenters/database.ts`, `presenters/bucket.ts`, `presenters/app-env.ts`, `presenters/project.ts`). Human output and data lines keep reading the working types, so a rename in JSON cannot silently change a human card. The internal renames that do reach human code (`projectId` → `project`) are type-checked.
- **`withoutNulls` is small and its type follows the runtime.** It makes every nullable field optional at any depth and keeps `null` items in arrays, which are values. Its tests check both the runtime and the type.
- **Engine untouched.** `git diff --name-only origin/main...HEAD` lists nothing under `packages/cli-engine`; decision 6 holds. The exit code for `service domain wait` timing out is recorded in `deferred.md` as needing the next engine change, with the interim (`error.code`).
- **`versionsDeleted` is correct against the real SDK.** compute-sdk 0.53.0 `destroyApp` calls `onDeploymentDeleted` once per deployment whose delete succeeded, and returns an error before the app delete if any failed, so the count on success equals the versions removed.
- **`waitedMs`** uses the same `start` the timeout uses (`domain-wait.ts` line 188), so it cannot exceed the timeout by more than one poll.
- **`auth whoami` and `project show` keep their `null`s as decided.** `whoami.ts` is not in the diff; `serializeProjectShow` writes `project: null` when unlinked, and output names records both exceptions.
- **Tests were moved to the new shapes, not weakened.** Where a test used to assert `null`, it now parses stdout and asserts the field is absent (`auth`, `feedback`, `postgres usage`, `service create`, `service list`). Delete tests gained `not.toHaveProperty("deleted")`. New tests cover `project show`'s one shape, `build list`/`build logs`, `domain wait`'s `domain.id` and `waitedMs`, `init` and `skills list` without `null`.

## Findings

### F01 — `auth workspace use` breaks create-prisma, and the changed-fields list says it does not

- **Location:** `packages/cli/src/commands/auth/session-ref.ts` lines 61–91 (`sessionWorkspace`); `packages/cli/src/commands/auth/workspace-use.ts` lines 141–146; `audit.md` "Changed fields", the `auth workspace use` line.
- **Issue:** `workspace.name` is now left out when the session does not know it (`credential-manager.ts` sets `workspaceName: undefined` in several paths, and `auth.test.ts`'s login test has such a session). create-prisma (`origin/main`, `src/tasks/composer/auth.ts`) decodes `auth workspace use` with `PrismaWorkspaceSchema`, whose `name` is `Schema.NullOr(Schema.String)`: a required key. An absent `name` fails its decode with "Prisma CLI returned an invalid result". This is the exact failure decision 3 kept `whoami`'s and `project show`'s `null`s to avoid. The changed-fields list states the change on one line ("`workspace.name` … left out when unknown") and on the next says create-prisma "reads `workspace`, which is unchanged". Slice 6 works from that list, so it would miss this break.
- **Suggestion:** Pick one, and make the list say it. Either keep `workspace.name: null` in `auth workspace use` until create-prisma accepts an absent field (the same exception as `whoami` and `project show`, added to output names' exception sentence), or keep it absent and correct the list: "`workspace.name` left out when unknown: create-prisma's `PrismaWorkspaceSchema` requires the key". The first is cheaper for users: `auth workspace list` already breaks create-prisma by rename (accepted under decision 3), but `workspace use` would otherwise break for the subset of sessions with no stored name, which is harder to notice.

### F02 — `project env` results still name a branch with flat fields and `envMap`

- **Location:** `packages/cli/src/types/app-env.ts` lines 10–22 (`EnvScopeDescriptor`, `EnvListTarget`); reached by `presenters/app-env.ts` `serializeEnvList` (`context.scope`, `context.target`, each item's `scope`) and `serializeEnvWrite` (`scope`), and `env-delete.ts` (`variable.scope`).
- **Issue:** Rule 3 and output names say a branch is `branch{name, id, role}` in every command. The `project env` results write it as `scope.branchName`/`scope.branchId` and `target.branchName`/`target.branchId`/`target.branchRole`/`target.branchExists`. `target.envMap` is the concept 3b removed from `branch list` because it always equals the role. `context.target` was a display string before this branch; 3b is the change that exposes this object, so its names become promised here. Output names has no entry for `scope`, `target`, `envMap` or `branchExists`, so `output-names.md` does not list every name the results use (the slice's "Done when").
- **Suggestion:** Serialize the scope and target through output names' vocabulary, for example `scope: {kind: "branch", branch: {id, name}}` and `target: {source, branch?: {id, name, role}, branchExists?}`, and drop `envMap` (it is `scope.role` or the branch's role). Add `scope` and `target` (and `branchExists` if kept) to output names. Update the changed-fields list.

### F03 — `git connect` and `git disconnect` result fields made optional with no change in output

- **Location:** `packages/cli/src/types/project.ts` lines 131–159 (`GitRepositoryConnection`); producer `controllers/project.ts` `toRepositoryConnection`.
- **Issue:** `id`, `repoId`, `defaultBranch`, `isPrivate`, `installation.id`, `connectedAt` and `updatedAt` went from `T | null` to optional. The producer's input type (`SourceRepositoryResponse`) has every one of these as a required, non-null field, so they were never `null` and are never absent. The new doc comment on `id` ("Left out before the Management API has recorded the connection") describes a case no code produces. 3c generates the published schema from this type, so these fields would be published as optional: a reader is told to handle an absence that cannot happen, and ADR 0008 counts a later move back to required as breaking.
- **Suggestion:** Make them required (`id: string`, …) and drop the comment on `id`. Keep `status: string` (decision 5).

### F04 — `liveUrl` and `versionsDeleted` are read from untyped progress callbacks instead of the SDK's return values

- **Location:** `packages/cli/src/commands/service/release.ts` lines 54–90 and 111–160; `version-promote.ts` line 63; `version-rollback.ts` line 138; `service/delete.ts` lines 70–91; `lib/app/app-provider.ts` `removeApp` (lines 386–411) and `promoteDeployment` (lines 496–510).
- **Issue:** The SDK returns both values: `promote` returns `appEndpointDomain`, `destroyApp` returns `deletedDeploymentIds`. The provider throws them away, and the commands instead fill an out-parameter from the progress callbacks, which the provider passes as `progress: options.progress as never` (and `removeApp` types it `unknown`). A renamed or dropped callback in a later SDK still compiles; `versionsDeleted` would then report `0` with exit 0, and `liveUrl` would silently fall back to the service's stored URL. The tests pass because the fake provider calls the callbacks, so they would not catch it either.
- **Suggestion:** Return the values from the provider: `removeApp` returns `{ id, name, versionsDeleted: destroyResult.value.deletedDeploymentIds.length }`, `promoteDeployment` returns `{ liveUrl: toAbsoluteUrl(promoteResult.value.appEndpointDomain) }`. The commands read those, and `PromoteOutcome`/`DestroyOutcome` and the extra reporter parameters go away.

### F05 — Already-live `promote` and `rollback` report `liveUrl` with no test

- **Location:** `version-promote.ts` line 63, `version-rollback.ts` line 138; `tests/service-version-promote.test.ts`, `tests/service-version-rollback.test.ts`.
- **Issue:** When the version is already live, no promotion runs and `liveUrl` comes from the stored service (`service.liveUrl` / `deploymentsResult.app.liveUrl`). That path is the one most likely to be wrong (for example if the stored URL were `null` for a live service, the field would vanish), and only the promoted path is asserted.
- **Suggestion:** Add one `--json` test per command for the already-live case asserting `liveUrl` and the existing diagnostic.

### F06 — No test that a command's printed JSON holds no `null`

- **Location:** tests across the diff; ADR 0008 rule 5.
- **Issue:** Rule 5 is checked command by command, mostly through `toMatchObject` on the in-memory envelope, which ignores extra fields and cannot see a stray `null`. Only `init`, `skills list` and a few fields elsewhere assert on stdout. A field added later as `T | null` to a working type and passed through a serializer that spreads it (`backupOutput` spreads `...backup`; `serializeEnvList` passes `variables` and `target` as they are; `items: result.keys`, `items: result.projects`) would print `null` with every test green.
- **Suggestion:** One test that walks the JSON printed by each command's existing happy-path fixture and fails on any `null`, with `auth whoami` and `project show` listed as the two exceptions. It belongs in this slice because it is the evidence for rule 5. (3c's schema validation will also catch it once schemas exist, but only for the shapes the schemas forbid.)

### F07 — The changed-fields list is incomplete

- **Location:** `audit.md`, "Changed fields (3b)".
- **Issue:** Compared with the diff, these renames and removals are not listed:
  - `bucket create`: `bucket.branchId` → `bucket.branch{id}` (listed only for `bucket list`).
  - `service create`: `service.liveVersionId` → `service.liveVersion{id}`, and null `region`/`liveUrl` left out (listed only for `service list`).
  - `service version show`: `service` left out when not resolved.
  - `postgres backup list`: `retentionDays` and each backup's `size` left out when unknown; `items[]` are now the backups, not `{name, id, status}`.
  - `postgres connection rotate`: `database` left out when unknown.
  - Connection objects (`postgres show`, `connection list`, `create`): null `createdAt` left out.
  - `service domain` (all): `project` is now `{id, name}` only; it used to carry the project's `url` and `defaultRegion` when the resolver had them.
  - `bucket key list`: `items[]` are now the keys (`id`, `name`, `role`, `valueHint`, `createdAt`), not `{name, id, status}`.
  Plus F01's mislabel and, once fixed, F02 and F03.
- **Suggestion:** Add these lines. The list is what slice 6 and the eventual `cli-breaks.json` entries are written from, so it must be complete.

### F08 — `bucket key create` keeps the credentials flat, against the audit's proposal, with no recorded reason

- **Location:** `presenters/bucket.ts` `serializeBucketKeyCreate`; `audit.md` table row for `bucket key create` and the "Kept, under rule 2" paragraph.
- **Issue:** The audit proposed `credentials{accessKeyId, secretAccessKey, endpoint}`. The branch keeps them at the top level. That may be the better choice (one level less for the most-read fields), but neither the "Kept" paragraph nor output names records it, so a reader of the audit cannot tell a decision from an omission.
- **Suggestion:** Either group them, or add a sentence to the "Kept" paragraph saying they stay flat and why, and list `accessKeyId`, `secretAccessKey` and `endpoint` in output names.

### F09 — Some sets the Management API owns are still closed string unions in what `--json` prints

- **Location:** `types/bucket.ts` `BucketKeySummary.role` (`"read" | "read_write"`, printed by `bucket key list`/`create`); `service/results.ts` `ServiceDomainDnsRecord.condition` and `type` (printed in `domain.dnsRecords`); `types/project.ts` `GitRepositoryConnection.builder` and `installation.status`.
- **Issue:** Decision 5: a value set the Management API owns is typed `string` in the result type, because 3c generates a closed `enum` from a literal union and the compatibility check then treats a new API value as a break. These four were missed. (Branch `role` is closed on purpose; output names says so.)
- **Suggestion:** Type them `string` in what is printed, with the known values in the doc comment, as the branch already does for `status` and `state`.

### F10 — `withoutNulls` turns any non-plain object into `{}`

- **Location:** `packages/cli/src/output/without-nulls.ts` lines 47–58.
- **Issue:** `strip` rebuilds every object with `Object.entries`. A `Date`, `URL` or class instance in a result would print as `{}` instead of what `JSON.stringify` writes today. None of the three result types it is applied to (`init`, `skills sync`/`list`, `feedback`) holds one now, so nothing is wrong today; but the helper is the documented way to meet rule 5 and will be reused.
- **Suggestion:** Recurse only into arrays and plain objects (`Object.getPrototypeOf(value) === Object.prototype || === null`), and return anything else unchanged. One test case with a `Date`.

### F11 — Two function doc comments now describe the wrong declaration

- **Location:** `packages/cli/src/commands/service/release.ts` lines 48–57 and 105–115.
- **Issue:** `PromoteOutcome` and `DestroyOutcome` were inserted between `promoteProgressReporter`'s and `destroyProgressReporter`'s doc comments and the functions, so each interface now carries two doc blocks and the functions none. Editors and the 3c generator read the nearest block.
- **Suggestion:** Moot if F04 removes the interfaces; otherwise move each interface above its function's doc comment.

### F12 — Doc comments on working types still say `null` where the printed result leaves the field out

- **Location:** `commands/init.ts` lines 61–65 (`script`), 96–99 (`agents`), 89 (`sync`); `commands/skills/results.ts` (`syncedVersion`, `library`).
- **Issue:** These say "null when …", but `--json` now leaves the field out. If 3c generates schemas from `WithoutNulls<InitResult>`, the descriptions it carries over would tell readers to expect `null`.
- **Suggestion:** Reword to "left out of `--json` when …" or "absent when …".

## Deferred (out of scope)

- **Exit code for `service domain wait` timing out.** Spec 3b asks for declared exit codes where a script would act differently. Engine 0.11.0 gives every failure exit 2, and adding failure codes is an engine change, which decision 6 holds for the next engine release. Recorded in `deferred.md`.
- **Named result types for 3c.** Many serializers return inferred object types (`serializeServiceList`, `serializeDatabaseShow`, …), and some fields carry their doc comment inside the object literal (`changed` in `serializeServiceCreate`, `serializeRunState`, `serializeDomainAdd`). A schema generator that reads type declarations may not see those comments. That is 3c's work (it chooses the generator and the type each command exports); noted here so 3c does not rediscover it.
- **Recording breaks in `cli-breaks.json`.** `cli-breaks.json` on `main` measures from `8.0.0-rc.43`, which predates engine 0.11.0 and so prints no command list; and no command declares an `outputSchema` until 3c. The check has nothing to compare these changes against yet, so there is nothing to record in 3b. The changed-fields list (F07) is the input for when there is.

## Already addressed

None: this is the first code review of 3b.

## Acceptance-criteria verification

The spec's 3b acceptance: every `--json` result follows ADR 0008 rules 1 to 8, with decisions 3, 5, 6 and 7; data reported only in events moves into results; declared exit codes where a script acts differently; `output-names.md` lists every name the results use.

| AC | Verdict | Detail |
| --- | --- | --- |
| Rule 1: a result is an object | **PASS** | Every changed `json:` returns an object literal or a serializer that does. Lists that were bare arrays in a field are wrapped in `{context, items, count}`. Asserted by the shape tests in `branch`, `bucket`, `postgres`, `project`, `service-list`, `service-version-list`, `build`. |
| Rule 2: no sentences; no echo of input | **PASS** | `recoveryCommands` (sentences duplicating `nextActions`) removed from `project show` and asserted absent. `project env list` items no longer carry `"KEY (source)"`. `build list` `errorMessage`, the domain's `failureReason`/`dnsDetail`/`heldBy.message` are kept and documented as not promised, as decision 7 asks; `feedback` `context` and `project rename` `previousName` recorded as data. |
| Rule 3: one concept, one name, listed in output names | **FAIL** | Most families follow output names (`project`, `branch{name}`, `liveVersion{id}`, `liveUrl`, `changed`, `wasCurrent`, `restoredFrom`, `branch.role`), and tests assert the new names. But the `project env` results name a branch as `branchName`/`branchId`/`branchRole` and keep `envMap`, and `scope`/`target` are not in output names (F02). |
| Rule 4: one kind of value per field | **PASS** | `postgres list` `status: "default"` became `isDefault` (asserted in `postgres.test.ts`); `project env list`'s overloaded `status` is gone; `context.workspace`, `context.project`, `context.bucket` are objects, not sometimes-name, sometimes-id strings. |
| Rule 5: no `null` (except `whoami`, `project show`) | **WEAK** | Serializers map every nullable working field to `undefined`, and `withoutNulls` covers `init`, `skills`, `feedback`. Stdout is checked for absence in `auth`, `feedback`, `init`, `skills list`, `postgres usage`, `service create`, `service list`. Most other tests use `toMatchObject` on the in-memory envelope, which cannot see an extra `null`; no test walks all printed results (F06). The exceptions hold: `whoami` unchanged, `project show` writes `project: null` (asserted). F01 is a rule-5 change that breaks a reader. |
| Rule 6: fixed sets are named, open where the API owns them (decision 5) | **WEAK** | `existing`/`alreadyInState` became `changed`; API-owned `status`/`state` sets are typed `string` with known values in doc comments. Four API-owned sets are still literal unions (F09). No test can assert openness until 3c's schemas. |
| Rule 7: one result type per command | **PASS** | `project env add`/`update` print `variables[]` with or without `--file`, `file` only with `--file`; asserted in `project.test.ts` (single-write tests now expect `variables: [...]`). `project show` has one shape with `setup` only when unlinked; asserted by the new test for both cases. |
| Rule 8: findings in `diagnostics` | **PASS** | No result carries a second findings shape. `promote`/`rollback` already-live notices stay diagnostics. `build logs` `errors[]` are log lines (data), not findings. `deploy`'s `message` warnings are Composer's and recorded in `deferred.md`. |
| Data from events moves into results | **PASS** with a gap | `liveUrl` on `promote` and `rollback` (asserted, promoted path only: F05); `versionsDeleted` on `service delete` (asserted `2`, matches the SDK's per-deployment callback); `domain.id` and `waitedMs` on `domain wait` (asserted present and typed). F04 is about how these values are obtained. |
| Declared exit codes where a script acts differently | **NOT VERIFIED** (deferred) | Not possible on engine 0.11.0; recorded in `deferred.md` under decision 6. |
| Decision 3: create-prisma's readers | **FAIL** | `auth workspace list` and `project list` renames are listed for slice 6 as decided. `auth workspace use` now omits `workspace.name` when unknown, which create-prisma's parser rejects, and the list calls that field unchanged (F01). |
| Decision 6: engine untouched | **PASS** | No file under `packages/cli-engine` in the diff. |
| Decision 7: review notes | **PASS** | `existing`/`alreadyInState` settled as `changed` with `action` kept separate; `context.project` for lists and `project` for single resources, written in output names; `errorMessage`, `feedback` `context`, `previousName` decided under rule 2 in the audit; `source` one concept in output names. |
| `output-names.md` lists every name used | **FAIL** | Missing `scope`, `target`, `envMap`, `branchExists` (F02), `accessKeyId`, `secretAccessKey`, `endpoint` (F08), and `localPin`, `directory`, `resolution`, `recentVersions`, `opened`, `period`, `metrics`, `retentionDays`, `dnsRecords`, `conditions`, `lines`, `truncated`, `errors`, `job` among others. Whether the list is meant to be complete in 3b or 3c is not stated; the spec's "Done when" applies to the slice. |
| Changed-fields list complete and true | **FAIL** | One false statement (F01) and the omissions in F07. |

### Summary

| Result | Count | ACs |
| --- | --- | --- |
| PASS | 8 | Rules 1, 2, 4, 7, 8; decisions 6, 7; events into results (with F05's gap) |
| FAIL | 4 | Rule 3, decision 3, output names complete, changed-fields list |
| WEAK | 2 | Rule 5, rule 6 |
| NOT VERIFIED | 1 | Declared exit codes (deferred to the engine) |
