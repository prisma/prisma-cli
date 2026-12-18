> **Inferred review spec**, written by the orchestrator (idunn-73). Sources: the request from the project-toolchain lead session; `.drive/projects/project-toolchain/slices/8-ga-levels/proposal.md` (line 78, "Must land before 8.0"); `.drive/projects/project-toolchain/plan.md` row 8; the diff `origin/main...claude/before-8-0-cli-fixes`.

# Spec: what this repository must land before 8.0

## Intent

Nothing in the project should wait on a release: the work goes to `main`, and the next release ships it. Three things go in one pull request.

## Requirements

1. **Plan.** Row 8 of the plan records that a Composer release including prisma/composer#532 lowers `dev`, `dev url`, `dev stop`, `deploy list` and `emulator list` from GA to Preview, and that those breaks are recorded. Row 8 no longer says the levels are on "this branch" (#472 merged).
2. **Recorded breaks.** `packages/cli/cli-breaks.json` names `"lastRelease": "8.0.0-rc.45"` and five `maturity-lowered` entries (old `ga`, new `preview`) for the five commands, recorded now so that the release that picks up Composer 0.46.0 passes `check:compat`. If the check rejected entries for a change not installed yet, that would need a fix to the check or release step.
3. **`studio` publishes a result schema.** Its `--json` result is `{}` (a session command ended by a stop); the schema is generated and published like other commands', and `outputSchema` names it.
4. **`telemetry status` escapes its data line.** It prints its lines through the engine's escaped fields, not raw strings; a Windows config path with backslashes comes out escaped. This is an engine change (the telemetry commands live in `packages/cli-engine`), so the engine version moves (0.12.3 → 0.12.4) and the conformance exceptions move with it.
5. Tests first: each behaviour has a test that fails without the change.

## Acceptance criteria

- AC1: plan row 8 is accurate as of this branch (levels merged in #472; five Composer entries recorded; both pre-8.0 items done). Plan row 1 records engine 0.12.4.
- AC2: `cli-breaks.json` has `lastRelease` 8.0.0-rc.45 and exactly five entries matching what `compareCli` would emit for those commands (subject = command path, kind `maturity-lowered`, old `ga`, new `preview`, no `at`). With Composer 0.45.0 still installed, the check passes (entries reported removable, not failing).
- AC3: `studio`'s `outputSchema` is `outputSchemaFor("studio")`; the generated schema uses only keywords the compatibility check compares; a real `--json` run stopped with SIGINT prints a result that validates against the closed schema.
- AC4: `telemetry status` stdout escapes `\` in the config path (and tab/newline/CR), proven by a test with a backslash in the path.
- AC5: engine is 0.12.4 and every consumer pins it; dev-channel conformance exceptions cover the real peers (0.12.2 releases and dev builds; 0.12.3 ORM dev build expected soon); no release is refused less than before.
- AC6: docs that said `studio` publishes no schema are updated; docs on recording a product break ahead of the pin move are accurate.
