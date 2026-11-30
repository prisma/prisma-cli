# Handover: `prisma` refuses a second copy of our packages (rollout item 19)

Written 2026-11-30 by ivanhoe-91, before a rate limit. Will has approved building this ("Yes, build it"). Nothing is built yet.

## Read first

- This project's `spec.md` (same folder): the agreed design, the reasons, and what was rejected. `deferred.md`: the CLI and Composer compatibility policy, out of scope.
- The previous session's transcript, for full context: `/Users/will/.claude/projects/-Users-will-Projects-prisma-prisma-cli--claude-worktrees-elegant-swirles-f0ef69/85cb964a-7746-4b9e-b93c-69a18af7d151.jsonl`.
- `wip/toolchain-research.md` in the old worktree `/Users/will/Projects/prisma/prisma-cli/.claude/worktrees/elegant-swirles-f0ef69` (gitignored, not in the branch): how `prisma` loads the toolchain today, with a path for every claim. Its key facts are repeated below.
- prisma-cli docs: `docs/architecture/adrs/0004-engine-version-pinning.md`, `docs/architecture/cli-engine-requirements.md` (R9 to R12), `docs/product/cli-help-standard.md`, `docs/product/cli-style-guide.md`, `docs/reference/error-reference.md`, `AGENTS.md`.
- prisma/orm: ADR 329 ("An application lists the platform packages, and our packages name each other as peers"), `planning/rollout-8.0.md` on branch `planning/prisma-8-ga` (item 19), `projects/ga-compatibility/plan.md` on branch `ga-compatibility` (project 13).

## The stream

This session is "the session for upcoming work on the `prisma` command-line tool" in prisma/prisma-cli, inside the Prisma 8.0 GA compatibility stream. The stream is led by thucydides-56 in session `local_3a52179f-44ee-4909-a23c-6e30572e1937`, which keeps the rollout checklist. Shared notes for the stream: `/Users/will/Library/Application Support/Claude/side-session-notes/local_3a52179f-44ee-4909-a23c-6e30572e1937/`. The job is the whole stream, not one ticket: when one piece merges, move to the next.

Done before this project: rollout item 20 (Linear TML-3989). `prisma orm init` now writes `import { definePrismaConfig } from 'prisma/config'` and no longer installs `@prisma/cli-engine` (prisma/orm#31253, merged 2026-11-29). TML-3989 is Done. Follow-ups filed, not ours unless assigned: TML-3991 (example apps use `prisma/config`), TML-3994 (Yarn does not install `temporal-polyfill`, so `orm init`'s contract emit fails).

## The problem

`prisma` carries its own `@prisma/orm-toolchain` (8.0.0-rc.25 on main) and imports it at startup (`packages/cli/src/cli.ts`). An ORM command loads the project's `prisma.config.ts`, which builds values with the project's copy of `@prisma/orm-framework`. When `prisma`'s copy is a different install, the framework refuses those values: data-type values carry a private-field mark (prisma/orm `packages/1-framework/1-core/framework-components/src/shared/data-type.ts`, `#constructedByItsType`), which a second copy cannot read. The user sees:

```text
✘ [CONTRACT.SOURCE_LOAD_FAILED] Failed to resolve contract source
  why: Codec pg/bool@1 takes only values of pg/bool, and was handed an object no data type constructed.
```

It names no versions. It happens even at the same version when the two are separate installs, for example a global `prisma`.

## What we decided, and why

- The goal is that no package of ours runs as two copies in one process. Supporting different versions is not a goal. A second copy fails before any command runs, naming both versions.
- Rejected: running the project's toolchain at another version. It needed a promise that two engine copies work together, and stand-in commands for ones an older toolchain lacks, which reintroduces the very problem. A Node module hook to share one engine was rejected because the CLI may run on Bun or Deno.
- Rejected: making framework values work across copies, by replacing the private-field mark with a check of the value's shape. The mark does contradict the ORM's error decision record (ADR 239), which requires recognition by shape because of duplicate copies; that is worth raising with the ORM separately. But it does not solve the core reason, below.
- Rejected: splitting the config entrypoint out of the toolchain. The config reaches the toolchain's migration code through its control descriptors, the application needs the toolchain for migration files and the vite plugin anyway, and the collision is between framework copies, not toolchain copies.
- Rejected earlier: a global "two copies loaded" guard. It existed as `RUNTIME.MULTIPLE_ORM_COPIES` and crashed Composer services, which load a second ORM copy on purpose.
- The core reason for running only the project's copy, which must go into the decision record this project publishes: what an ORM command writes (`contract emit`, migrations, generated files) is read later by the application's own runtime. A newer toolchain could write output an older runtime does not understand, even if it reads the older project perfectly.
- This reverses project 13's original reason ("updating `prisma` must not lock a user out of an older project"). A user who updates `prisma` past their project's ORM release now has to run the project's own `prisma` or update the project.

## What to build (in prisma/prisma-cli)

1. Before an ORM or Composer command runs, the shell resolves `@prisma/orm-toolchain`, `@prisma/orm-framework` and `@prisma/cli-engine` (plus `@prisma/composer` for Composer commands) from the project and from its own location, and compares real file paths. Resolve from the current directory, or from the directory of the `--config` file; ignore a result above the repository boundary (the first directory with `.git`, as config discovery does). `packages/cli/src/lib/skills/resolve.ts` already resolves a package from a directory.
2. Same paths: run. Any different path: stop before loading anything, with a structured error naming the package, both versions and both locations. Next actions: `npx prisma <command>`, or put the project's ORM packages and its `prisma` on one release. Nothing resolves from the project: use the shell's own copies (`orm init` in an empty folder).
3. The CLI still decides the command tree, as today.
4. The check is in the shell and runs only for product commands. Platform commands such as `prisma auth login` never run it.
5. Add the error to `docs/reference/error-reference.md`, write its text to `docs/product/cli-help-standard.md`, add unit tests (fixtures with real id and path shapes, and both sides of a comparison never written from one constant), and an e2e happy path per `AGENTS.md`.
6. Open the pull request through the Drive process, with a `/drive-code-review` before it is marked ready, and a fresh-reader review of its title and description. Fold `spec.md` into that pull request; no doc-only pull request.

Then, in prisma/orm, through a session there: rewrite rollout item 19 and the project 13 plan to describe this behaviour and its cost, and amend ADR 329, which still describes a check comparing minor versions. Tell thucydides-56 when it merges.

## Branch and state

- Branch `claude/project-toolchain`, off prisma-cli `main` at 619abb44, pushed to the `bot` remote (`git@github-wmadden-electric:prisma/prisma-cli.git`). It holds only this Drive folder.
- The old branch `claude/tml-3989-save-exact-f08aee` (closed pull request prisma/prisma-cli#413, npm `--save-exact`) is dead. Do not reuse it.

## Machine rules

- Run only the test files your change touches, plus typecheck and lint for the package you change. Never a whole suite or a whole-repository build; CI does that. Will runs many sessions at once on this machine.
- Run every build, install, typecheck, multi-package lint or test run through the shared lock: `lockf -t 3600 /Users/Shared/claude-shared/heavy-command.lock <command>`. Put both rules, with the reason, in every subagent brief.
- Keep working files in a gitignored `wip/` folder in your worktree, never `/tmp`.
- Push only through the `bot` remote. Commit with `git commit -s --trailer "Signed-off-by: Will Madden <madden@prisma.io>"`.
- Implementers: Opus at medium effort. Reviewers: Opus at high effort.
- Turn on Auto-fix and auto-merge for the pull request and follow it to merge.
