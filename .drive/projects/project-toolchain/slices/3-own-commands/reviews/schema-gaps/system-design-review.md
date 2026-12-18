# System-design review: every command but `lsp` names a result schema

Branch `claude/result-schema-gaps` against `origin/main`, reviewed as `git diff origin/main...HEAD`. Round 1 reviewed tip `8afa7852`, round 2 `623482fb`, round 3 `d0279f14`, round 4 `8c7e911d`, and round 5 reviews tip `7af38e11`. Spec: `wip/review-code/schema-gaps/spec.md`. Read: ADR 0008 (all, with care for "Schemas", rule 6 and the command list), ADR 0004 (the "while the products catch up" paragraph), `docs/product/output-conventions.md`, `docs/product/error-conventions.md` ("A server's code is data" and "Errors from the systems below the API"), `docs/reference/output-names.md`, `docs/reference/error-reference.md` (the API failure entries), `docs/architecture/package-structure.md`. The repository has no `.drive/CODE-REVIEW.md`.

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

## Verdict

The result-schema design is sound, and every architect-class finding is fixed or recorded. Nothing architect-class is open. Two items remain, outside this lens: N02 needs a line in the pull request description, and the plan's `#PRNUM` placeholders need filling.
