# System-design review: every command but `lsp` names a result schema

Branch `claude/result-schema-gaps` against `origin/main`, reviewed as `git diff origin/main...HEAD`. Round 1 reviewed tip `8afa7852`, round 2 `623482fb`, round 3 `d0279f14`, round 4 `8c7e911d`, round 5 `7af38e11`, round 6 `73da8a61`, and round 7 reviews tip `de648b8c`. Spec: `wip/review-code/schema-gaps/spec.md`. Read: ADR 0008 (all, with care for "Schemas", rule 6 and the command list), ADR 0004 (the "while the products catch up" paragraph), `docs/product/output-conventions.md`, `docs/product/error-conventions.md` ("A server's code is data" and "Errors from the systems below the API"), `docs/reference/output-names.md`, `docs/reference/error-reference.md` (the API failure entries), `docs/architecture/package-structure.md`. The repository has no `.drive/CODE-REVIEW.md`.

## What the change does, as system shape

ADR 0008 says every command's result has a JSON Schema file. The package that owns the command exports it, and the command's `outputSchema` names it, so the compatibility check can compare it with the last release. Four mounted commands had none. The branch closes the gap without adding a new concept:

- The engine now owns result schemas for its own `telemetry status`, `telemetry enable` and `telemetry disable`. It exports them as `@prisma/cli-engine/cli/telemetry-*-output.schema.json`, following the ADR's naming rule.
- The `deploy` wrapper copies Composer's `outputSchema`, because it prints Composer's deploy result on both of its paths. ADR 0008 now says that a wrapper which prints another package's result unchanged may name that package's schema, and that a release of that package can then change the wrapper's result, which the compatibility check reports.
- `packages/cli/tests/output-schema-coverage.test.ts` makes the rule hold for every mounted command, the ORM's and Composer's included. A result or session command must name a schema. A server command (`lsp`) is exempt by its kind, which the ADR now states.
- ADR 0008 moves to Accepted.

Round 2 adds a second, separate change: `PROJECT.ENV_API_ERROR` (on 401 and 403) and `VARIABLE.FORBIDDEN` now carry `meta.apiCode`. A new test, `packages/cli/tests/api-error-meta.test.ts`, pins `meta.status` and `meta.apiCode` for every API failure code. See N01.

## What fits well

- **Engine generator, engine pattern.** The engine generates the telemetry schemas from arktype types, as it does its protocol schemas. `tests/schemas.type-test.ts` holds each one equal to its TypeScript type. Since round 2, the types and the generated schemas are in one build-time module, `telemetry/result-types.ts`, and `schema-source.ts` is back to the protocol documents only.
- **Arktype stays at build time.** `commands.ts` imports only `telemetry/output-schemas.ts`, which is a map of file names.
- **The output form matches the rest.** The generated files have the same shape as the CLI's own. `reason` is an `enum`, which rule 6 reads as a closed set, and `output-names.md` records it as closed. Every field now has a description. The description of `enabled` says it is the resolved value for this run, not the stored preference.
- **Names agree with the vocabulary.** `TelemetryPreference` and `telemetryPreferenceResultType` now use the word that the error code, the schema descriptions and `output-names.md` use.
- **File names are checked against package exports.** The engine test resolves each `outputSchema` through `package.json` `exports`.
- **`deploy` copies, not restates.** A new test in `deploy.test.ts` checks both paths' `--json` result against Composer's schema file.
- **ADR 0004** describes the dev-channel exceptions without version numbers, so it stays accurate.

## Round 1 findings: status at 623482fb

| ID | Finding | Status |
| --- | --- | --- |
| D01 | `TelemetryDecision` reused the module's word for the resolved status | Fixed: `TelemetryPreference`, `telemetryPreferenceResultType`, local `preference` |
| D02 | The `lsp` exception was keyed by name, not by kind | Fixed: the rule filters on `server-command`; the named list is empty and keeps its check |
| D03 | ADR 0008 did not exempt server commands, and the amendment log missed the telemetry sentence | Fixed in "Schemas" and in the 2026-12-18 note |
| D04 | ADR 0008 did not cover a wrapper naming another package's schema | Fixed: one sentence in "Schemas", with what it means for compatibility |
| D05 | `package-structure.md` put the telemetry files under `./schemas` | Fixed: its own bullet, "files only"; the engine README also lists them |
| D06 | Schema concerns were spread over three engine modules | Fixed: the map moved to `telemetry/result-types.ts` |
| D07 | `enabled` had no description | Fixed |

## Round 2 findings: status at d0279f14

| ID | Finding | Status |
| --- | --- | --- |
| N01 | The test pinned `meta.apiCode` on 5xx answers, against the error conventions | Fixed by keeping the conventions: one helper, `apiFailure` in `lib/management-api-error.ts`, gives a 4xx answer its message, `status` and `apiCode`, and gives a 5xx answer a generic `why` and `status` alone. The test pins a 4xx and a 5xx case per site. `PROJECT.CREATE_FAILED` and `PROJECT.RENAME_FAILED` gain the same meta. The domain errors' meta drops `hint`, which was already a next action. See R01 for the one exception |
| N02 | The API-failure work is a separate concern in this pull request | To be stated in the pull request description |
| N03 | Four error builders are exported only for the test | Accepted as is: they stay inside `@prisma/cli` |

The helper is the right shape. The rule for a 5xx answer now lives in one function that every site calls, so a new site gets it by default and cannot drift. Before this change, each domain had its own copy of the same branch.

## Round 3 findings: status at 8c7e911d

| ID | Finding | Status |
| --- | --- | --- |
| R01 | `BUILD.API_ERROR` relayed every 5xx message, though the API documents only `build logs`' 503 | Fixed: `buildLogsApiError` relays only a 503, and `build list` uses `apiFailure`. The conventions now list it under Relayed ("a 5xx answer whose message the API documents as written for the caller"), not as an exception |
| R02 | The conventions said every command follows the 5xx rule, but the `service` commands' Compute SDK path did not | Fixed by bringing the path in line, so the sentence now holds: the provider throws `ApiAnswerError` for a failed answer, and `SERVICE.LOGS_FAILED` and `PROJECT.ENV_FILE_APPLY_FAILED` carry the meta too |

`service/target.ts` now recognises a missing service by `error.status === 404`, not by matching the message "Resource Not Found". That follows the conventions' rule that the CLI "does not sort failures by reading message text".

## Round 4 findings

### Does `ApiAnswerError` keep "assign at origin"? Yes.

The rule: "The site that detects the failure names the code. No boundary rewrites a code on the way out." `ApiAnswerError` carries no CLI error code. It carries data only: the HTTP status, and `apiFailure`'s result (the `why`, the meta, and for a 4xx answer the hint). The provider detects that a request failed, but it does not know which user operation failed. The first site that names a code is the command, which raises `SERVICE.DEPLOY_FAILED` or `SERVICE.DELETE_FAILED`. Nothing rewrites that code afterwards. The API's own code stays in `meta.apiCode`, as "a server's code is data, not your code" asks. So the rule holds, in the sense it was written for: no code is replaced on the way out, and none is built by concatenation.

Its shape is mostly right. One class carries the 4xx/5xx policy across the throw, so a provider cannot let a 5xx answer's text escape through `Error.message`. Two details are worth fixing.

### F01. The command reads `ApiAnswerError`'s message as its `why`, so the hint and summary go there too, unlike every other site

Location: `packages/cli/src/lib/management-api-error.ts` lines 57–80 (the constructor builds `message` as `"<summary>: <why> <hint>"`). `packages/cli/src/commands/service/errors.ts` lines 82–92 (`causeDetail` uses `cause.message` as `why`).

At every site that calls `apiFailure` directly, the API's hint becomes the error's fix or next action, and the `why` is the API's message alone. Through `ApiAnswerError`, the `service` commands get a `why` made of the provider's summary, then the message, then the hint, joined into one string. The command's own summary is then printed above it. So for the same kind of 4xx answer, the hint sits in a different field depending on which command failed. And `why` repeats a summary the command already gives. The class already holds the parts separately in `failure`. Only the reader flattens them.

Suggestion: in `causeDetail`, when the cause is an `ApiAnswerError`, use `cause.failure.why` as the `why`, and give `cause.failure.hint`, when present, as a next action, in the same form as the other sites. Keep the joined `message` for logs and for callers that only print an `Error`.

### F02. Two identical exported `apiCallError` functions build `ApiAnswerError`

Location: `packages/cli/src/lib/app/app-provider.ts` line 1062 and `packages/cli/src/lib/app/branch-database-api.ts` line 272.

Both are now the same one line, and both are exported. A single constructor in `lib/management-api-error.ts`, such as `ApiAnswerError.fromResponse(summary, response, body)`, removes the copy. It would also leave one obvious way to raise the error from a failed `ctx.api` call. Low.

### F03. `PROJECT.ENV_FILE_APPLY_FAILED` replaces the write's own code, which the variable commands deliberately do not (existing, now pinned)

Location: `packages/cli/src/controllers/app-env-file.ts` lines 318–360; `docs/reference/error-reference.md`, `PROJECT.ENV_FILE_APPLY_FAILED` and `VARIABLE.FILE_IMPORT_STOPPED`.

When one write in `project env add --file` fails with `PROJECT.ENV_API_ERROR` (or a 401/403 under that code), the command raises `PROJECT.ENV_FILE_APPLY_FAILED` instead, with the inner error as its cause. That is a boundary rewriting a code, which "assign at origin" forbids. It also drops the inner error's `prisma auth login` next action. This change did not start that. But it now copies the inner `status` and `apiCode` into the outer meta and documents them, which makes the rewritten code look intended, just before 8.0 makes it a promise.

The `project variable` commands already solve the same problem the conventional way. A failed write "keeps that code and its next actions" and carries a `VARIABLE.FILE_IMPORT_STOPPED` warning that names the keys already written.

Suggestion: align `project env --file` with that pattern before 8.0, or record why the two differ. Aligning is a change to a pre-existing code and its users' scripts, so it can be its own small change. In that case, write it into the project's deferred list as a known divergence, rather than leave it implicit. Copying the meta in this pull request is harmless either way.

## Not architect-class (routed)

- `.drive/projects/project-toolchain/plan.md` rows 1 and 3 still say `#PRNUM`. Fill in the number when the pull request is opened.
- Moving ADR 0008 to Accepted is a scope addition, recorded in the spec's additions.

## Round 4 findings: status at 7af38e11

| ID | Finding | Status |
| --- | --- | --- |
| F01 | The `service` commands used `ApiAnswerError`'s joined message as their `why` | Fixed: `causeDetail` reads `failure.why`, and the hint becomes a next action, as at every other site. The custom-domain fallback path takes the same route |
| F02 | Two identical `apiCallError` helpers | Fixed: one `ApiAnswerError.fromResponse` |
| F03 | `PROJECT.ENV_FILE_APPLY_FAILED` replaces the failed write's own code | Recorded in `.drive/projects/project-toolchain/deferred.md`, with the reason it can wait: `project env` is Preview and is being replaced. Agreed: a Preview command makes no promise, so 8.0 does not lock the divergence in |

## Round 6 findings (73da8a61, answering review comments on prisma/prisma-cli#483)

What fits: `ApiAnswerError` is now a `TaggedError`, like the repository's other provider errors (`better-result`), and is checked with `.is`. Its `summary` is back in the `why`, so the `why` names the request that failed, while the hint stays a next action. `service logs` gives a 4xx answer's hint as the fix. The eight codes that gain `status` and `apiCode` (backup not found, restore conflict, backups unsupported, project delete blocked, project transfer rejected, and the variable group codes) are each raised from exactly one API answer, so their meta is always present and means one thing. The compute SDK's `DestroyAggregateError` message lists only ids, so the 5xx rule holds for the teardown `why`.

### G01. `SERVICE.DELETE_FAILED`'s meta has two shapes, chosen by how many versions failed

Location: `packages/cli/src/lib/app/app-provider.ts` (`computeSdkError`, the `DestroyAggregateError` branch; `ServiceTeardownError`); `packages/cli/src/commands/service/errors.ts` (`causeDetail`); `docs/reference/error-reference.md`, `SERVICE.DELETE_FAILED`.

When one version's teardown fails, the error is unwrapped, and meta is `{ status, apiCode }`. When two fail, meta is `{ failures: [{ deploymentId, status, apiCode }] }`, with no top-level status. So a script that reads `meta.status` gets it when one version failed and not when two did. To read this code safely, it has to know about both shapes, and the choice between them depends on how many versions the service happened to have, not on what kind of failure it was. That is an accidental distinction, and it becomes a promise at 8.0.

The structural line is which step failed:

- A single request before the teardown (`showApp`, or `destroyApp` refused outright) failed: top-level `status` and `apiCode`, as at every other site.
- The teardown of versions failed: `failures` always, with one entry or more.

The `why` and the hint can still come from the only failure when there is one. Suggestion: let only the meta follow that line, and say so in the error reference. A script then checks `failures` for a partial teardown, and `status` for anything else, with no count to think about.

### G02. The meta field says `deploymentId`, though this repository calls it a version

Location: `ServiceTeardownError.failures` in `app-provider.ts`; the `SERVICE.DELETE_FAILED` entry.

`output-names.md` defines `version` as "A version of a service (the Management API calls it a deployment)". The `why` and the error reference already say "version ids". Scripts read meta under ADR 0008 as they read results, so a newly promised meta field should use the repository's name: `failures[].versionId`. Two smaller points in the same place:

- The `why` is the SDK's text ("Failed to destroy 2 deployment(s): …"), which uses the API's word. Write the CLI's own sentence, naming versions.
- The field's type is `{ deploymentId: string } & Record<string, unknown>`, which is looser than what it promises. Give it a named type: `{ versionId: string; status?: number; apiCode?: string }`.

### G03. The plain not-found codes should not carry `status`, and the conventions should say why

Codes: `SERVICE.VERSION_NOT_FOUND`, `SERVICE.DOMAIN_NOT_FOUND`, `PROJECT.NOT_FOUND`.

My recommendation is no. These codes are the "Modelled" kind: the code itself says everything a script needs. More importantly, each one is mostly raised without any answer to report:

- `PROJECT.NOT_FOUND` comes from a name lookup in `project/resolution.ts`.
- `SERVICE.DOMAIN_NOT_FOUND` comes from a list in `service/target.ts`, which does not hold the hostname.
- `SERVICE.VERSION_NOT_FOUND` comes from `showDeployment` returning nothing, and only on `service logs` from a 404.

If these codes carried `status` where an answer happened to exist, their meta would depend on how the failure was detected, which a script cannot know. The eight codes above are different, because each is always raised from one answer.

The rule that settles this case belongs in the conventions, because the current sentence ("Every command that raises an error from a Management API answer follows this section… meta carries `status`…") read literally covers `SERVICE.VERSION_NOT_FOUND` on the logs path. Suggestion: add one clause to `docs/product/error-conventions.md`. "A code that is always raised from one API answer carries that answer's `status` and `apiCode`. A modelled code that the CLI also reaches without an answer, such as a not-found found by lookup, carries neither, so its meta does not depend on how it was detected."

## Round 6 findings: status at de648b8c

| ID | Finding | Status |
| --- | --- | --- |
| G01 | `SERVICE.DELETE_FAILED` meta changed shape with the number of failed versions | Fixed: a failed teardown always reports `meta.failures`, even with one entry. A single request before the teardown reports top-level `status` and `apiCode`. A lone teardown failure still gives its `why` and, for a 4xx, its hint |
| G02 | `deploymentId`, the SDK's `why`, and a loose type | Fixed: `versionId`, the CLI's own `why` ("Could not delete version …"), and the named type `VersionTeardownFailure` |
| G03 | Whether the plain not-found codes carry `status` | Left unchanged, as recommended. The error conventions now say that a code always raised from one answer carries its `status` and `apiCode`, and a modelled code the CLI can reach without an answer carries neither |

## Verdict

The result-schema design is sound, and every architect-class finding from all rounds is fixed or recorded (F03 in `deferred.md`). Nothing architect-class is open. Outside this lens, N02 still needs a line in the pull request description.
