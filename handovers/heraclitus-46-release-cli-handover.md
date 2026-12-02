# Handover: the CLI side of the December 2026 coordinated release (heraclitus-46)

Written 2026-12-02 by heraclitus-46, the CLI session (`local_693610ca-3de4-4607-bf94-163c3b90e329`), because the account is about to be rate limited. Read this file first. The full transcript is at `/Users/Shared/claude-shared/handovers/heraclitus-46-release-cli-transcript.jsonl`, if you need detail this file leaves out.

## The project

Will wants four things released only once we are confident they work together: the ORM (prisma/orm), Composer (prisma/composer), the CLI Engine (`@prisma/cli-engine`) and the CLI (`prisma` and `@prisma/cli`). The last two both live in prisma/prisma-cli. The ORM's main had 72 unreleased commits, 25 of them breaking. Composer and the CLI had to change to stay compatible with it.

- **Coordinator:** blackwell-57, session `local_c232e1ed-6196-4b81-9c22-7628f4e6f158`. Report to it with SendMessage, not to Will. It gives the go for each release.
- **ORM session:** odin-65 (release-orm), `local_95ce6de8-20b1-4e8d-8414-874ee29f9003`. It is releasing ORM 8.0.0-rc.26.
- **Composer session:** prince-13 (release-composer), `local_72117e7b-4076-4c7e-a5fd-3765cf4ec688`. Its draft is prisma/composer#472, which it publishes as preview builds.
- **The plan:** `/Users/wmadden/Projects/prisma/orm/wip/release-coordination-2026-12.md`, in wmadden's ORM checkout. There are three phases:
  1. Make each repo's main compatible with the others' main, tested against dev builds.
  2. Run an end-to-end check.
  3. Release in this order, each on the coordinator's go: CLI Engine (not needed, see below), then ORM rc.26, then Composer, then the CLI.
- **Shared notes:** `/Users/wmadden/Library/Application Support/Claude/side-session-notes/local_c232e1ed-6196-4b81-9c22-7628f4e6f158/`.
  - `orm-consumer-impact-list.md` is the ORM's list of breaks affecting consumers. CLI items are L1 to L8.
  - `cli-release-notes.md` is this session's record: engine verdict, evidence, findings for other sessions, and each end-to-end run.
- **Sessions waiting on the CLI release:** anastasia-63, loggins-98, romeo-32 and khan-87. The coordinator tells them when it ships, not you.

## Where the CLI stands

### Draft pull request: [prisma/prisma-cli#420](https://github.com/prisma/prisma-cli/pull/420)

The branch is `claude/follow-orm-composer-main`, at head `e81a1f02`, pushed through the `bot` remote. That head merges in main's #421; the end-to-end runs below were on `04779ef1`, which differs only by that merge. The tree is clean. Auto-fix was on for it in the old session; turn it on again in yours.

What it changes:
- It mounts the ORM's new commands `migration ref policy set|show|delete` in `packages/cli/src/cli.ts`, and adds help text for the `migration ref policy` group and the updated `migration ref` group. CLI dev builds have failed to publish since 2026-11-27 because these commands were missing.
- It pins `@prisma/orm-family-sql` and `@prisma/orm-target-postgres` in `packages/cli` and `packages/prisma`. From rc.26, `@prisma/orm-postgres` names them as peers.
- `scripts/update-product-versions.mjs` gives those two packages the toolchain's version.
- `pnpm-workspace.yaml` exempts them from pnpm's minimum release age.
- New tests check that every ORM and Composer package the CLI pins is watched by that script and exempt from the minimum release age.
- `docs/oss/release-automation.md` gains the section "When a product adds, renames or removes a command". It is the release procedure below.

Its committed pins are still the released ORM 8.0.0-rc.25 and Composer 0.40.0. On those pins the three mounts point at commands that do not exist, so the CLI cannot build its command tree and the pull request's CI fails. That is expected while it is a draft.

- **Do not push to #420 until the pins move.** Each CI run's e2e job creates a scratch project in the e2e workspace that it cannot delete with a broken CLI. The suite deletes leftover scratch projects after a day, but there is no reason to make more.
- **Do not mount the commands conditionally** (only when the installed ORM has them). Will rejected that on 2026-12-01: product code must not detect which build it was built with. The mounts land in one change together with the pin move.

### Reviews

A `/drive-code-review` ran two rounds, system design and code. Every finding is fixed or recorded. The artifacts are in the old worktree, under `wip/review-code/branch-follow-orm-composer-main/` (`/Users/wmadden/Projects/prisma/prisma-cli/.claude/worktrees/wonderful-fermi-be9c4d/`). The pull request description was checked by a reader with no context.

### CLI Engine verdict: no release

`packages/cli-engine` has no source change since 0.10.4. Only its devDependencies changed. Open PRs #257 and #276 are stale drafts. composer#441 needs nothing from the engine. The ORM and Composer keep their exact pin on 0.10.4. The coordinator agreed.

### Version number

#420 will release exactly `prisma` 8.0.0-rc.37. The ORM's rc.26 upgrade guide says "8.0.0-rc.37 or later", and it ships before the CLI does.

- `pnpm bump-version` adds one to main's committed root version, which is 8.0.0-rc.36.
- The version-update workflow (`update-product-versions.yml`) opens its own "Release 8.0.0-rc.37: follow the products..." pull request when the ORM publishes, and on each daily run. That pull request moves the pins but lacks the mounts, so `mount-coverage.test.ts` fails inside the required `Test` check and it cannot merge.
- The workflow closes only pull requests on `product-versions/*` branches or titled `Bump to version ...`. It never closes #420.
- The only risk is a manual CLI release from another session, or an admin bypassing the failing check. The coordinator was asked to warn the waiting sessions.

### cloud-deploy-action

No `deploy` argument changes. `prisma/cloud-deploy-action` v1's test passes against the dev CLI. Run it with no stored Prisma credentials (an empty `HOME`); otherwise the CLI gets past the credential check that the test expects.

## Evidence so far

The final completed run used:
- **CLI:** #420 at `04779ef1`, packed.
- **ORM:** 8.0.1-dev.38, from ORM main at `33a1ef746e`.
- **Composer:** preview from #472 at `b3209b9`.
- **CLI Engine:** 0.10.4.

All of it passed:
- Build, typecheck and 100 tests in the touched files.
- ORM commands on a local Postgres, including the policy commands.
- A fresh `prisma deploy` of Composer's `orm-demo` example.
- The upgrade path:
  1. Deploy with released rc.36.
  2. Switch to the new versions. `db verify` refuses with `CONTRACT.PRISMA_SPACE_BEHIND`, as designed.
  3. `db sign --no-advance-ref`, then `db verify` passes.
  4. Redeploy. The data is kept.

The preview projects are deleted. Details are in `cli-release-notes.md`.

Since then the ORM added prisma/orm#31318 (prepared statements for `in` lists) and one more fix, #31328. The final ORM build is the dev build after #31328, probably 8.0.1-dev.40. The coordinator confirms the version, and Composer sends new preview links.

## Next steps

### 1. Final end-to-end run on the dev build after #31328

Wait for the coordinator's version and prince-13's links, then run the fresh deploy and the upgrade path. The coordinator said those two are enough. A quick rerun of the ORM commands is cheap, though.

**Build the CLI against those versions** in your worktree of #420, without committing:
1. Run `node scripts/update-product-versions.mjs --channel dev`. This sets the ORM to its dev tag; check it is the version the coordinator named.
2. Point the three Composer dependencies in `packages/cli/package.json` and `packages/prisma/package.json` at the commit addresses prince-13 sends, of the form `https://pkg.pr.new/prisma/composer/@prisma/composer@<sha>`.
3. Add `blockExoticSubdeps: false` to `pnpm-workspace.yaml`.
4. Run `pnpm install --no-frozen-lockfile`, `pnpm build`, the typecheck, and the touched tests: `cd packages/cli && pnpm exec vitest run tests/mount-coverage.test.ts tests/orm-mount.test.ts tests/e2e-coverage.test.ts tests/second-copy.test.ts tests/deploy.test.ts`.
5. Pack into a new folder: `pnpm pack --pack-destination ../../wip/tarballs-<x>` in `packages/cli-engine`, `packages/cli` and `packages/prisma`.
6. Afterwards, restore the committed files: `git checkout packages/cli/package.json packages/prisma/package.json pnpm-lock.yaml pnpm-workspace.yaml`.

**Projects** go under `wip/`, each with its own `pnpm-workspace.yaml`. Without one, pnpm treats the project as part of the repo's workspace and links the repo's packages. Each project needs:
- `packages: []`
- `minimumReleaseAge: 0`
- `blockExoticSubdeps: false`
- `allowBuilds: {esbuild: true}`
- `overrides` pinning these to the packed files: `@prisma/cli`, `@prisma/cli-engine`.
- `overrides` pinning all three Composer packages to the commit addresses. Use the same addresses in the project's own dependencies.

**Always use the commit addresses.** pkg.pr.new serves the same build under a `@472` address too. Mixing the two installs two copies of `@prisma/composer`. The CLI's second-copy check then correctly refuses `prisma deploy` with `CLI.SECOND_PACKAGE_COPY`.

**Fresh deploy:**
1. Export `examples/orm-demo` from the Composer commit: `git -C /Users/wmadden/Projects/prisma/composer archive <sha> examples/orm-demo | tar -x -C <dir> --strip-components=2`.
2. Copy `migrations/app/refs/production.json` to `migrations/app/refs/<env>.json`. The example migrates to the ref named after the environment.
3. In `package.json`, replace the `workspace:` and `catalog:` dependencies: `effect` 4.1.4, the Composer commit addresses, the ORM version, and `prisma` as `file:` of the packed tarball.
4. Run `pnpm install`, then `bun run build`.
5. Run `prisma deploy --name <unique> --environment <env> --yes` with the deploy credentials loaded (`set -a; . ~/.config/prisma-compose/deploy.env; set +a`, never print them) and `PRISMA_REGION=us-east-1`.
6. Check that `curl <service url>/` returns `{"ok":true,...}`.

**Upgrade path:**
1. Use the example as tagged `v0.40.0`. Composer main's example uses a Composer feature newer than 0.40.0 and fails with rc.36 (`targetRef "[object Object]"`).
2. Install `prisma` 8.0.0-rc.36, Composer 0.40.0, `@prisma/orm-postgres` 8.0.0-rc.25, `effect` 4.1.4 and `pg` 8.22.0, and deploy.
3. Overwrite the sources with the new commit's example, without its `package.json`, and add the environment's ref file.
4. Switch the dependencies to the new set, then reinstall and rebuild.
5. Get the database URL into a file without printing it: `prisma postgres connection create <db_id> --project <name> --branch <env> --name <n> --json`. The URL is at `.envelope.result.connectionString`.
6. Run `db verify --db` (it should refuse with `CONTRACT.PRISMA_SPACE_BEHIND`), then `db sign --no-advance-ref --db`, then `db verify --db` (it should pass).
7. Redeploy, and check that the row count went up, which shows the data was kept.

**Cleanup:**
1. Delete each project: `prisma project delete <proj_id> --confirm <proj_id>`.
2. Report the exact versions, commits and results to the coordinator.
3. Append the run to `cli-release-notes.md`.

### 2. Release, only on the coordinator's go

This happens after the ORM and Composer have published.

1. Check that the released Composer names the same ORM version as its peers: `npm view @prisma/composer-prisma-cloud@<version> peerDependencies`. Its exact dependency on `@prisma/orm-toolchain` must match too.
2. On #420, run `node scripts/update-product-versions.mjs --channel release`, then `pnpm bump-version`. The second should produce 8.0.0-rc.37; if it does not, stop and tell the coordinator. Commit with two sign-offs and push through `bot`.
3. Retitle it `Release 8.0.0-rc.37: ...`, never `Bump to version ...`, and update the description to match. Use the `write-pr-description` skill, and drop the "draft" and "before marking it ready" parts.
4. Run `/drive-code-review` on the new commit. Earlier reviews do not cover it, although it should be only the pins and the version.
5. Mark it ready, wait for CI, get the approval (CodeRabbit, or Will if it does not give one), and merge. Merging to main publishes the release under `next`, not `latest`: main's #421 changed that on 2026-12-02. Check that `prisma@8.0.0-rc.37` is on npm under `next`.
   - `latest` moves only when a maintainer runs `promote.yml` with a one-run npm token (see "Procedure: promote a release to `latest`" in `docs/oss/versioning.md`). That is Will's step, normally after the ORM, Composer and CLI releases have been checked together.
   - Tell the coordinator, because the ORM's upgrade guide says "8.0.0-rc.37 or later", and a bare `npm install prisma` gets rc.37 only after promotion.
   - The ORM and Composer also publish under `next` now. `update-product-versions.mjs` reads both `next` and `latest` and takes the newer, so step 2 picks up their releases as soon as they publish.
6. Close the automation's own `product-versions/...` release pull request with a comment that #420 superseded it.
7. Tell the coordinator. Afterwards, the CLI dev publish from main should work again; check the next `publish.yml` run.

## Rules this work runs under

- Act as the `wmadden-electric` bot. Push through the `bot` remote. Commit with `-s --trailer "Signed-off-by: Will Madden <madden@prisma.io>"`. If commit signing fails, add `-c gpg.ssh.program=ssh-keygen`.
- Run every install, build, typecheck, test or pack through `lockf -t 3600 /Users/Shared/claude-shared/heavy-command.lock <command>`. The machine has crashed from load before.
- Never run whole test suites or whole-repository builds in a loop. Run only the touched test files; CI runs the rest.
- Pass these rules on to any subagent you start.
- Reviewers run on `model: "opus", effort: "high"`. Every pull request needs a `/drive-code-review`, and every description needs the `write-pr-description` skill.
- macOS has no `timeout` command.
- The safety check blocks `rm` with a glob or wildcard. Pack into a new folder instead.
- Write plainly and briefly. Lead reports with the result.
