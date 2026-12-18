# Code review: every command but `lsp` names a result schema

Range: `origin/main...HEAD` on `claude/result-schema-gaps`. Round 8 reviews tip de648b8c (earlier rounds: 73da8a61, 3a154e39, 7af38e11, 8c7e911d, d0279f14, 623482fb, 8afa7852). Spec: [spec.md](spec.md). No pull request yet.

## Summary

The change does what the spec asks. `deploy` names Composer's schema, the engine generates and exports closed-form schemas for the three `telemetry` commands, and a new test fails when a mounted command names no schema. Rounds 2 to 8 fixed F01 to F09. Round 8 (de648b8c) builds the `VARIABLE.GROUP*` test rows from a `Response`. It also makes a failed teardown always report `meta.failures` with each failed `versionId`, and the CLI now writes the `why` itself. No findings are open.

## What looks solid

- The telemetry schemas are generated from arktype types, and `tests/schemas.type-test.ts` holds each type equal to the TypeScript type the command reports. Removing `'ci'` from the `reason` type makes `tsc` fail at `schemas.type-test.ts:125`. The schema cannot drift from the code without a type error.
- `reason` is an `enum` of the five values `TelemetryStatusReason` has, so it is a closed set as ADR 0008 asks. Objects carry no `additionalProperties: false`, which matches the rule that a result may gain fields. The runtime test checks that the printed keys equal the schema's properties exactly, so an undeclared field still fails in this repository.
- The built `dist/cli/` holds all three files; `package.json` exports them, and `files: ["dist"]` ships them.
- The compatibility check resolves a schema from the installed `prisma` package directory. `prisma` depends on the engine directly, so `@prisma/cli-engine/cli/...` resolves to the shell's 0.12.5 even when a development build has a second, older engine copy for the ORM or Composer.
- `deploy` passes Composer's result through unchanged on both paths (`service.ts` returns `composerDeploy(...)` at lines 293 and 380), so naming Composer's schema is right.
- The conformance exceptions cover each version the ORM and Composer can peer today: the pinned releases peer 0.12.2 (checked in `node_modules`: `@prisma/composer-cli` 0.45.0 and `@prisma/orm-toolchain` 8.0.0-rc.29), and development builds may peer 0.12.3 or 0.12.4. All six are limited to the `dev` channel, so a release is still refused until the products peer 0.12.5. ADR 0004 describes the exceptions without version numbers and stays accurate.
- The version bump reached every pin: the engine's `version`, `packages/cli` and `packages/prisma` dependencies, and the lockfile. No other file names `0.12.4` except the conformance reasons, which describe history.

## Findings

None open.

## Deferred (out of scope)

- None.

## Already addressed

| Finding | Fixed in | How |
| --- | --- | --- |
| F02: engine README missing the telemetry schema files | 623482fb | README lists the three `cli/telemetry-*-output.schema.json` entry points. |
| F06: the error conventions said every command follows the 5xx rule; the compute provider's errors did not | 8c7e911d | `ApiAnswerError` in `lib/management-api-error.ts` takes its message from `apiFailure`. Both `apiCallError` functions and the 17 compute SDK error paths (`computeSdkError`) throw it, and `SERVICE.DEPLOY_FAILED` and `SERVICE.DELETE_FAILED` read `meta` from it. `SERVICE.LOGS_FAILED` and `PROJECT.ENV_FILE_APPLY_FAILED` carry the answer's meta. The 404 check for a missing project now reads the status, not the text "Resource Not Found". `build logs` relays only its documented 503; other 5xx answers from `build list` and `build logs` are internal. |
| F01: placeholder pull request numbers in the plan | 04474eb9 | The plan names prisma/prisma-cli#483. |
| F09: the `VARIABLE.GROUP*` rows did not test reading `status` and `apiCode` from the answer | de648b8c | `groupRouteError` and `groupWriteError` are exported, and the rows are built from a `Response` and an error body through them. |
| F08: the service errors' `why` no longer said which request failed | 3a154e39 | `ApiAnswerError` keeps the request's summary, and `causeDetail` builds the `why` as `${summary}: ${failure.why}`. The test asserts `Failed: <message>` for a request; a compute SDK error has no summary and keeps the message alone. |
| F07: `PROJECT.CREATE_FAILED` took any `code` property as the API's code | 8c7e911d | `extractApiCode` reads only the SDK's `ApiError`; a test checks an `ECONNREFUSED` error gets no meta. |
| F04: the API-failure test pinned `meta.apiCode` on 5xx answers, against the error conventions | d0279f14 | `apiFailure` in `lib/management-api-error.ts`: a 5xx answer gives a generic `why`, `meta: { status }` and no hint; a 4xx answer gives the API's message, `status`, `apiCode` when sent, and the hint. Every covered builder uses it. `BUILD.API_ERROR` still shows a 5xx message (GitHub rate-limit wait for `build logs`), with status-only meta; documented in the error reference and the test. |
| F05: "every Management API failure code" wider than the test | d0279f14 | `PROJECT.CREATE_FAILED` and `PROJECT.RENAME_FAILED` now carry meta; the domain errors drop `hint` and a null `apiCode`; the test covers those three; the plan lists exactly the covered codes. (The error conventions' wording is F06.) |
| F03: no test of `deploy`'s printed result against Composer's schema | 623482fb | `deploy.test.ts` asserts `deploy.outputSchema === composerDeploy.outputSchema` and validates the `--json` result of both paths (Composer app, one Service) against `@prisma/composer-cli/cli/deploy-output.schema.json` with Ajv 2020. Both pass. |

## Checks run

### Round 1 (8afa7852)

All through the machine lock, one file at a time.

- `packages/cli-engine`: `vitest run tests/telemetry-commands.test.ts`: 24 passed. `packages/cli`: `vitest run tests/output-schema-coverage.test.ts`: 2 passed.
- Planted defects, each reverted:
  - Removed `outputSchema` from the `deploy` wrapper: the coverage test failed with `expected [ 'deploy' ] to deeply equal []`.
  - Removed `installationIdStored` from the built `telemetry-status-output.schema.json`: the telemetry schema test failed for `status`.
  - Changed `enableTelemetry` to `string` in the built `telemetry-enable-output.schema.json`: the test failed for `enable`.
  - Removed `'ci'` from the `reason` arktype: `tsc --noEmit` in the engine failed at `tests/schemas.type-test.ts:125`.

### Round 2 (623482fb)

- `packages/cli-engine`: `vitest run tests/telemetry-commands.test.ts`: 24 passed; `tsc --noEmit`: clean. `packages/cli`: `vitest run tests/api-error-meta.test.ts tests/deploy.test.ts tests/output-schema-coverage.test.ts`: 94 passed.
- Planted defects, each reverted:
  - Removed `apiCode` from `PROJECT.ENV_API_ERROR`'s 401/403 branch and from `VARIABLE.FORBIDDEN`: `api-error-meta.test.ts` failed on exactly those three rows (ENV 401, ENV 403, VARIABLE 403).
  - Removed `outputSchema` from the `deploy` wrapper: the coverage test failed with `expected [ 'deploy' ] to deeply equal []`.
  - Added `lsp` to `WITHOUT_SCHEMA`: the exception test failed with `lsp is not a mounted result or session command`. The coverage rule now exempts server commands by kind and keeps the exception list empty.
- The rename to `TelemetryPreference`, the move of `telemetryOutputSchemas` into `result-types.ts`, and the new description of `enabled` are in the rebuilt `dist/cli/` files.

### Round 3 (d0279f14)

- `packages/cli`: `vitest run` on the six touched test files (`api-error-meta`, `branch`, `bucket`, `git`, `postgres`, `project`): 426 passed. `tsc --noEmit`: clean. `biome check` on the 19 changed TypeScript files: no findings (only Biome's own internal warnings about a `node_modules` type file).
- Planted defect, reverted: made `apiFailure` keep `apiCode` and the hint on a 5xx answer. `api-error-meta.test.ts` failed for all ten sites that use it at 503. The domain site has its own 5xx branch and stayed green, as expected.
- `app-provider.ts` now throws the SDK's error itself, not `new Error(message)`. Its only caller is project create and link; both check `ctx.signal.aborted` first, so a cancelled create still settles as cancelled.

### Round 4 (8c7e911d)

- `packages/cli`: `vitest run` on the touched tests (`api-error-meta`, `service-logs`) and on the tests of the touched source (`build`, `service-delete`, `service-list`, and the eleven other `service-*` tests plus `project` that assert `SERVICE.DEPLOY_FAILED`, `SERVICE.DELETE_FAILED`, `PROJECT.NOT_FOUND` or `PROJECT.ENV_FILE_APPLY_FAILED`): 467 passed in 17 files. `tsc --noEmit`: clean.
- Planted defects, each reverted:
  - `ApiAnswerError` let a 5xx answer's message through: `api-error-meta.test.ts` failed for `SERVICE.DEPLOY_FAILED` and `SERVICE.DELETE_FAILED` at 503, from all three sources (compute SDK, provider request, branch database request): 6 failures.
  - `build logs` relayed every 5xx: the 502 row failed.
  - `build logs` relayed no 5xx: the 503 row and `build.test.ts` "passes on the API's reason when GitHub limits requests" failed.
- Checked for leftovers: no `throw new Error(<sdk error>.message)` remains in `app-provider.ts` or `branch-database-api.ts`. The two plain errors left are not API answers (missing streaming credentials; a created database with no connection string). `streamDeploymentLogs` still throws the SDK's error unchanged, but no command calls it.

### Round 5 (7af38e11)

- `packages/cli`: `vitest run tests/api-error-meta.test.ts tests/service-delete.test.ts`: 64 passed. The new test checks that for a 409 from the compute SDK and from a request, `SERVICE.DEPLOY_FAILED` and `SERVICE.DELETE_FAILED` take the API's message as `why` and its hint as a `user-choice` next action.
- `deferred.md` records that `project env --file` rewrites the failed write's code to `PROJECT.ENV_FILE_APPLY_FAILED` and loses the inner `prisma auth login` action. Deferring it is reasonable: the command is Preview and is being replaced by `project variable`.

### Round 6 (3a154e39)

- `packages/cli`: `vitest run tests/api-error-meta.test.ts`: 46 passed.

### Round 7 (73da8a61)

- `packages/cli`: `vitest run` on `api-error-meta`, `cli-command`, `service-logs`, `service-delete`, `postgres`, `project` and `variable`: 575 passed in 7 files. `tsc --noEmit`: clean.
- Planted defects, each reverted:
  - Dropped each failure's meta in the `ServiceTeardownError` mapping: "keeps each failure's status, and apiCode for a 4xx, under meta.failures" failed.
  - Disabled the unwrapping of a single failure: `SERVICE.DELETE_FAILED` failed at 409 and 503.
  - Dropped `meta` from `PROJECT.TRANSFER_REJECTED`: its row failed.
  - Set `apiCode: undefined` in `groupNotFound`: no test failed (F09).
- `ServiceTeardownError`'s `why` is the SDK's message, which lists only the deployment ids, so no 5xx text reaches the user. A failure that is not an API answer, such as a timeout, carries only its `deploymentId`. The service logs advice now uses the API's hint for a 4xx answer and keeps the retry advice for 5xx. `ApiAnswerError` is a better-result tagged error, and no `instanceof ApiAnswerError` check is left.

### Round 8 (de648b8c)

- `packages/cli`: `vitest run tests/api-error-meta.test.ts tests/service-delete.test.ts tests/variable.test.ts`: 237 passed. `tsc --noEmit`: clean.
- Planted defects, each reverted:
  - Set `apiCode: undefined` in `groupNotFound`: the `VARIABLE.GROUP_NOT_FOUND` row failed. This is the defect that went uncaught in round 7.
  - Dropped `apiCode` from `groupWriteError`'s 409 answer: the `GROUP_ALREADY_EXISTS`, `GROUP_LIMIT` and `GROUP_RULE_CONFLICT` rows failed.
- `ServiceTeardownError` now always carries `meta.failures`, one entry per failed `versionId`. For a single failure, the `why` and the hint come from that version's answer under the 4xx/5xx rule. For several failures, the `why` lists the version ids. No text from a 5xx answer reaches the `why`.

## Acceptance-criteria verification

| AC | Verdict | Detail |
| --- | --- | --- |
| AC1: `deploy` names Composer's result schema, and its printed result fits it | **PASS** | `command.ts` copies `composerDeploy.outputSchema`; `deploy.test.ts` asserts the two are equal and validates both paths' `--json` result against Composer's schema (fixed in 623482fb). |
| AC2: the three `telemetry` commands name engine schemas at `cli/telemetry-<verb>-output.schema.json`, exported and built | **PASS** | `output-schemas.ts` maps each command to its file; `package.json` exports all three; `dist/cli/` holds them. The engine test resolves each command's `outputSchema` through the package exports and reads the file. |
| AC3: the telemetry schemas match what the commands print, in ADR 0008's closed form | **PASS** | Built schemas inspected: `reason` is an `enum` of the five `TelemetryStatusReason` values; all fields required. The type test holds the arktype types equal to `TelemetryStatus` and `TelemetryDecision`; the runtime test validates real `--json` output and checks the keys match exactly. Both proven able to fail. |
| AC4: a test fails when a mounted command, the ORM's and Composer's included, names no schema and is not excepted; `lsp` is exempt with a reason | **PASS** | `output-schema-coverage.test.ts` iterates `mountedCommands`, which includes every ORM and Composer command the CLI mounts. Since 623482fb it exempts server commands by kind (ADR 0008 now says a server command has no result schema) and checks `lsp` is among them. Planting the `deploy` defect, and an `lsp` exception, each made it fail. |
| AC5: each named schema file can be read | **PASS** | `compat-check.test.ts` `builtOutputSchemas` reads every named schema with `readFileSync`, which throws on a missing file; the test comment points there. |
| AC6: "Not here" comment in `result-schemas.ts` updated | **PASS** | It now says where `deploy` and `telemetry` get their schemas. |
| AC7: engine bumped to 0.12.5, every pin updated | **PASS** | Engine `version`, `packages/cli` and `packages/prisma` dependencies, lockfile. No stray `0.12.4` pins. |
| AC8: conformance exceptions allow the ORM and Composer to peer 0.12.2, 0.12.3 and 0.12.4 against the shell's 0.12.5, each with a reason and `removeWhen`, on `dev` only | **PASS** | Six entries, all `shellPin: "0.12.5"`, `channel: "dev"`. Matching in `cli-conformance/src/checks/tarball.ts` uses the family pin, shell pin and package, so each version needs its own entry, as here. Installed peers are 0.12.2. |
| AC9: ADR 0004 accurate; plan row 1 says 0.12.5 and why; `deferred.md` bullets for `deploy` and `studio`/`service logs` removed | **PASS** | ADR 0004 names no version and needs no change. Plan row 1 says 0.12.5 publishes the telemetry schemas (with the F01 placeholder). Both `deferred.md` bullets are gone, plus the already-fixed telemetry escaping bullet. `studio`'s schema exists on main (`tests/studio.test.ts` checks it). |
| AC10: docs that list commands without schemas updated | **PASS** | `output-conventions.md`, `output-names.md`, `package-structure.md`, the engine README and ADR 0008 updated. |

### Summary

| Result | Count | ACs |
| --- | --- | --- |
| PASS | 10 | AC1–AC10 |
| FAIL | 0 | |
| NOT VERIFIED | 0 | |
| WEAK | 0 | |
