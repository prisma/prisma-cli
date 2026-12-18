# System-design review: `claude/before-8-0-cli-fixes`

Range: `origin/main...HEAD` (round 1: cbdf455f, e92ddd87, d21c00e6; round 2 adds 834e85cd). Spec: `spec.md` in this folder (inferred). Lens: architect.

Read: `AGENTS.md`, ADR 0004 (engine version pinning, including "While the products catch up to a new engine version"), ADR 0008 (schemas, session commands, the compatibility check and its record), `docs/oss/release-automation.md`, `docs/product/output-conventions.md` (result schemas), `docs/reference/glossary.md`, slice 8 proposal. No `packages/cli-engine/AGENTS.md`, `packages/cli/AGENTS.md` or `.drive/CODE-REVIEW.md` exist on this branch.

## What changes in the system's shape

1. **`studio` gets a result schema.** A new named result type `StudioJson` (empty interface) joins `RESULT_TYPES`, and `studio` declares `outputSchema`. The engine already accepted `outputSchema` on session commands (ADR 0008, amended 2026-12-16; engine 0.12.0), so no engine change is needed. This fits the existing pattern exactly: named type, generated schema, `outputSchemaFor`, listed in `result-types.ts`. The `{}` result matches ADR 0008's rule that a stopped command's schema must accept `{}`.
2. **`telemetry status` moves from string data lines to fields.** This removes one of the "string data lines during the move to fields" that ADR 0008 tolerated, so the engine's own commands now follow the engine's escaping rule. Correct layer: the commands live in the engine, so the engine version moves (0.12.4) and ADR 0004's catch-up exceptions follow.
3. **Composer's five level drops are recorded ahead of the pin move.** This is a new use of `cli-breaks.json`: an entry recorded before the change it describes is installed. `release-automation.md` documents it.

No new prefixes, namespaces or layers. `StudioJson` follows the `<Command>Json` naming of its siblings.

## Findings

Round 2 (834e85cd): no open findings. The round 1 findings below are kept for the record; see "Already addressed".


### S01: the reason given for `service logs` publishing no schema is no longer true, and the two session commands now differ for no structural reason

- **Location:** `packages/cli/src/result-schemas.ts` lines 8–9; `docs/product/output-conventions.md` line 718.
- **Issue:** The old text excluded both `studio` and `service logs` because "the engine takes `outputSchema` on result commands only". That stopped being true with engine 0.12.0. The branch now excludes `service logs` as "a Preview session command". Preview is not the distinction the system uses: many Preview commands publish schemas (`branch list`, `service list`, `build logs`, and the rest of `RESULT_TYPES`). So the stated discriminator does not partition the commands. A reader reading cold concludes "Preview commands publish no schema", which is false. Both session commands have the same `{}` result and the same engine support.
- **Suggestion:** Give `service logs` a schema the same way (`ServiceLogsJson`, an empty interface, in `RESULT_TYPES`), so every command of this repository with a result publishes one and the exclusion list holds only `deploy` (Composer's) and the engine's `telemetry` commands. If it is kept out on purpose, state the real reason (for example, that its result is expected to change) in both places, not its level.

### S02: "removable" now means two different things in the compatibility record

- **Location:** `packages/cli/cli-breaks.json`; `docs/oss/release-automation.md` line 100; the advice text in `packages/cli/scripts/compat-check-core.ts` (`renderRecordAdvice`, around line 306, unchanged).
- **Issue:** ADR 0008 defines a removable entry as one that "matches no break", and the check prints it as `removable from packages/cli/cli-breaks.json: dev [maturity-lowered]: no current break matches it`. Until now that meant "obsolete, delete it". This branch adds a second meaning: "recorded ahead, keep it". The five entries will print that line on every pull request until Composer 0.46.0 is pinned. Someone reading the check output, with no knowledge of the doc paragraph, is told to remove entries that must stay; if they do, the pin's pull request fails again. The entry's `reason` text says "recorded ahead", but the check output does not show the reason.
- **Suggestion:** Small and local: have the advice line include the entry's `reason` (or say "no current break matches it; if it was recorded ahead of a pin move, keep it"). Also add one sentence to ADR 0008's paragraph on the record, since it is the record's design authority and today describes removable entries only as obsolete. An explicit `pending`/`ahead` field is not justified for one use.

### S03: ADR 0004 says one catch-up exception per product; the code now holds two per product

- **Location:** `packages/cli/scripts/conformance.ts` lines 126–166; `docs/architecture/adrs/0004-engine-version-pinning.md` line 52.
- **Issue:** ADR 0004 describes "one exception per product" while products catch up. The branch has two per product (peer 0.12.2 and peer 0.12.3), because 0.12.4 was bumped before the products caught up with 0.12.3. The exceptions are keyed by (product, product's peer version), so the code is right and the ADR is now slightly inaccurate. The real rule is "one exception per engine version a product's published build may peer". Low impact, but it is the record a later engine bump will be done from.
- **Suggestion:** Amend the sentence in ADR 0004 to "one exception per product and per older engine version its builds may peer", or note in the plan that consecutive engine bumps stack exceptions.

## Already addressed

| Finding | Fixed in | What changed |
| --- | --- | --- |
| S01 | 834e85cd | `service logs` declares `outputSchema` with an empty `ServiceLogsJson`, listed in `RESULT_TYPES` and `result-types.ts`. The exclusion list in `result-schemas.ts` and output conventions now holds only `deploy` (Composer's) and the engine's `telemetry` commands, both for a true reason. Both session commands are now treated alike. |
| S02 | 834e85cd | The check's advice for an entry that matches no break now says to keep it if it was recorded ahead of a change not yet pinned, and prints its reason. A test covers the message, and a second test checks that the real `cli-breaks.json` covers exactly the five lowered Composer commands. ADR 0008 is unchanged; that is acceptable, because its statement that such an entry "is reported as removable" stays true, and `release-automation.md` documents recording ahead. |
| S03 | 834e85cd | ADR 0004 now says one exception per product and per older engine version that product's builds may still require, which matches `conformance.ts`. |

## Checked and fine

- **Dependency direction.** `studio/command.ts` imports `outputSchemaFor` from `result-schemas.ts`, as other commands do. `StudioJson` living in `command.ts` rather than an `output.ts` matches `feedback` and `init`, which also keep their result type in the command file.
- **Engine boundary.** The telemetry change uses the engine's existing `DataLine` type; no new presentation concept.
- **Recorded entries.** Subjects are command paths, kind `maturity-lowered`, `old`/`new` levels, no `at`, matching the record's format in `release-automation.md`. `lastRelease` 8.0.0-rc.45 is the current last release. The documented expiry ("stops applying if a `prisma` release comes out before the pin moves") matches the check's `recordIsStale` behaviour.
- **Docs and plan.** Output conventions, release automation and the slice proposal are updated with the change. The proposal's "it needs the next engine" was already out of date before this branch; the new text says both items are done, which is accurate.

## Out of this lens

- Whether the studio test proves the closed-schema validation the spec's AC3 asks for (the new test asserts `toEqual({})` and `outputSchema`, not schema validation directly): code-review pass.
- Whether a 0.12.3-peering dev build is safe beside a 0.12.4 shell: covered by the dev-channel exception mechanism; correctness is for the code-review pass.
