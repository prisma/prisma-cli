# System-design review: which `prisma` commands are GA at 8.0

Range: `origin/main...f1649454` on branch `claude/project-toolchain-ga-levels-bfa556` (three commits: the proposal, the recorded decision, and the code change).

Spec: `.drive/projects/project-toolchain/slices/8-ga-levels/proposal.md`, section "Decision (2026-12-17)". Also read: ADR 0008 as amended here, `plan.md` row 8, the new test `packages/cli/tests/command-levels.test.ts`, the deploy wrapper, and in pdp-control-plane (`origin/main`) `services/management-api/routes/helpers/openapiExperimental.ts` and the "Marking endpoints as experimental" section of `services/management-api/docs/api-design-principles.md`. There is no `.drive/CODE-REVIEW.md` in this repository.

## What the change adds

A rule for where a command's maturity level comes from, and a check that keeps it true:

- ORM commands take the level of `@prisma/orm-toolchain` (GA). Composer's take Composer's (Preview, set in Composer). Neither is checked here.
- A command of this repository is Preview when an operation its result comes from is experimental in the management API, and GA otherwise. Operations used only to look up an id (address resolution) do not count.
- 27 commands (`service`, `build`, `branch`, `git`, `project env`) plus the `deploy` wrapper declare `maturity: "preview"`.
- `command-levels.test.ts` holds a hand-written map from each of this repository's commands to its result operations, parses the experimental disclaimer out of the SDK's generated `index.d.ts`, and asserts each command's declared level equals the level the map implies.

The new guarantee: when an SDK update marks an endpoint stable (or experimental), the unit suite fails until the affected commands' levels are changed to match. A new command of this repository also fails the test until it is added to the map.

## What is sound

- **The rule is the right shape.** A command's promise cannot be stronger than the live API it depends on, because the platform serves one API to every installed `prisma`. Deriving the level from the platform's own stability marker, instead of judging 66 commands one by one, puts the source of truth where the risk actually is. It also gives a mechanical path to GA ("the platform marks it stable"), which is better than a promise to revisit.
- **The lookup exception is justified.** A lookup failing makes a command fail, it cannot change what a script reads. Excluding it avoids lowering all of `postgres` and `bucket` because of the address form, and an argument cannot carry its own level anyway.
- **Boundaries.** ORM and Composer commands are excluded by identity against their command families, so each product owns its own levels. Composer's six are set in Composer, not overridden here. The `deploy` wrapper is this repository's object and correctly carries its own level.
- **Reading the disclaimer is a documented contract, not a scrape of incidental text.** pdp-control-plane's API design principles name the description disclaimer as one of the three required markers, and `describeExperimentalRoute` is the only place `x-prisma-stability` is set and always adds the disclaimer with it. So the disclaimer and the extension cannot drift apart today.
- **ADR placement.** The rule lives in ADR 0008 with its reason, and the ADR names the test that enforces it. That is the right home: ADR 0008 already owns what a level means and the default-is-GA rule.
- **Naming.** `RESULT_OPERATIONS`, `sdkOperations`, `ownCommands`, and the describe text "command levels follow the platform's stability" read cold as what they are. "Result operation" versus "lookup" is the same distinction the ADR draws, in the same words. No qualifier prefixes are introduced.

## Findings

### S01. The map is the weak link: nothing ties it to the code the command actually runs

The check is only as true as `RESULT_OPERATIONS`, and the map is maintained by hand with no link to what each command calls. The test catches a misspelled operation and a missing command, but not:

- a command that starts calling a new experimental operation for its result (the command stays GA, and the test passes);
- an entry that has drifted from the code.

The drift already exists in small ways. `git disconnect` lists only `DELETE /v1/source-repositories/{id}`, but its result is built from `GET /v1/source-repositories` (`toRepositoryConnection(existing)` in `commands/git/disconnect.ts`). `service list` lists `GET /v1/apps`, while the address path uses `GET /v1/services`. None of these changes a level today, because every operation involved is experimental. But they show that the map describes intent at one moment, and the ADR text ("checks each command's level against the SDK") reads as if the level is derived from what the command does.

Also, the lookup exception is encoded only by absence. A reader of the map cannot tell "left out because it is a lookup" from "forgotten".

Suggestion, in order of cost:

1. Say the limit plainly in ADR 0008's new paragraph: the map is maintained by hand, and whoever changes which endpoints a command calls updates it. Put the same sentence next to the e2e rule in `AGENTS.md`, which is where an agent adding a call will look.
2. Record lookups explicitly, for example a second map of lookup operations per command, so the exception is visible and reviewable. The "names only operations the SDK has" test then covers both.
3. Later (deferred, not this slice): derive the observed operations from a real run. The e2e suite already runs every command against the real API; an `openapi-fetch` middleware could record each command's operations, and a test could require that every observed operation is listed as either a result operation or a lookup. That turns the map from a claim into something checked.

### S02. The test enforces equality, but ADR 0008 makes the platform's stability a ceiling

ADR 0008 says a command's level "can be no higher than its package's level, and may be lower". The decision applies the same idea to endpoints: they cap what we can promise. The test instead asserts `declared === expected`, so a command with stable endpoints cannot be held below GA for a reason of its own (for example a command shipped as `ea`, or one whose result schema is not published yet: the proposal notes `studio` has none, and lists it GA only because it is to land before 8.0). Under this test, the only way to lower such a command is to edit the test.

Suggestion: keep the property that an SDK update forces a visible change, but model the two cases separately. Assert that no command is above its ceiling. Assert that a command below its ceiling appears in a small, reasoned exceptions map (the same pattern as `EXCLUSIONS` in `e2e-coverage.test.ts`). An endpoint becoming stable still fails the test for every command not in that map.

### S03. The equality check and the compatibility check can demand opposite things after 8.0

If a platform update marks an endpoint a GA command uses as experimental, this test requires lowering the command to Preview. After 8.0, the `CLI Compatibility` check counts a lowered level as a break and (once deferred item 3 lands) refuses it until the ORM's next major. The SDK update is then blocked from both sides. That outcome is arguably correct, since it surfaces a platform change that would break a promise, but neither the ADR nor the test says what should happen next (talk to the platform team; keep the command GA and pin the SDK; record a break). Suggestion: one sentence in ADR 0008's new paragraph naming this case and the intended response.

### S04. The SDK drops the machine-readable marker, so the check parses prose

The platform's spec carries `x-prisma-stability: experimental` "for machine-readable stability metadata", and the SDK's generator drops it, so the test parses `index.d.ts` line by line, depending on its indentation and comment layout. The sanity test only catches the case where every experimental operation is lost. A partial loss (say a layout change that moves some disclaimers) would make the test demand raising some commands to GA, which a developer could "fix" by removing their `maturity` line.

Suggestion: in this slice, anchor the parser with a known pair (one operation that must be experimental, such as `GET /v1/services`, and one that must not be, such as `GET /v1/projects`), so a parser regression fails on the anchor instead of on the levels. Deferred: ask the SDK to export the stability metadata (for example a generated map of operation to stability), and read that.

### S05. The proposal's status line is out of date on this branch

`proposal.md` still says "No command's level has been changed in code yet", but commit f1649454 changes them. `plan.md` row 8 is correct. Suggestion: update the status line in the same pull request.

## Out of scope for this pass (routed)

- Whether the parser handles every layout case, whether the 27 levels are each correct against the code, and the `cli-breaks.json` timing: code-review pass.
- Whether the help notice reads well to a new user, and the policy page wording in prisma/web: devrel.
- Whether 38 GA commands is the right product bet versus "only the ORM's commands GA": product; the proposal argues it and the decision records it.

## Round 2: commit 028dc3ea

Read `f1649454..028dc3ea` fresh.

| Finding | Status | Detail |
| --- | --- | --- |
| S01 map not tied to code | Resolved for this slice | Entries completed (for example `git disconnect` now lists `GET /v1/source-repositories`; `project env` lists the branch calls). ADR 0008, the test header and a new `AGENTS.md` section all say the list is kept by hand and must be updated when a command reads its result from another operation. Lookups are still left out by omission, not listed; the header now says so, which is acceptable. Recording real calls in the e2e run stays a possible later step. |
| S02 equality versus ceiling | Resolved | `LEVEL_EXCEPTIONS` (level plus reason) lets a command differ from its operations' level, and failure messages name the reason and the ADR section. |
| S03 conflict with the compatibility check | Resolved | ADR 0008 now says a GA command stays GA through an exception, and the platform's change is the platform's break to undo. That is a clear position with a reason. |
| S04 parsing prose | Resolved for this slice | The sanity test now pins `GET /v1/services` as experimental and `GET /v1/databases` as stable. Asking the SDK to keep `x-prisma-stability` remains a deferred improvement. |
| S05 stale status line | Resolved | Status line now states what this branch changes and reconciles the 28/5 split. |

### New findings

- **S06. An exception that is no longer needed is never noticed.** If the platform undoes the change (S03's intended outcome), the exception still holds the level and the test passes; the exception outlives its reason. Suggestion: fail when an exception's level equals the level the operations give, so the entry is removed once the platform is fixed. Also fail when an exception names a command that is not one of this repository's commands.
- **S07. `level` is typed `string`.** Type it as the engine's maturity type, so an exception cannot name a level that does not exist.
