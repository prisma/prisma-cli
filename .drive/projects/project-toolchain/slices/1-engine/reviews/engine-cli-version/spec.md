> **Inferred review spec**, written by the orchestrator (idunn-73). Sources: the request from the project-toolchain lead session (quoted below), the diff `origin/main...claude/engine-cli-version`.

# Spec: commands can read the running CLI's name and version

## Intent

`prisma orm init` (prisma 8.0.0-rc.45) runs `pnpm add -D prisma@latest`. When npm's `latest` tag is behind the running release (every release under `next`), that installs an older `prisma`, with an older ORM, next to the running one, and init then fails with `CLI.SECOND_PACKAGE_COPY`. The fix agreed is that init installs the exact version of `prisma` that is running. Commands cannot see that version today: `CommandContext` in `packages/cli-engine` does not carry it. `ctx.host` describes the machine, not the product. The engine already knows the name and version (`createCli({ name, version })`).

## Requirements

1. The engine gives each command the name and version of the CLI running it, on `CommandContext`, in a shape that fits the engine's existing patterns. The design is best effort; a better place or shape is acceptable with reasons.
2. A test fails without the change and passes with it.
3. The engine version moves 0.12.2 → 0.12.3 via `pnpm bump-cli-engine-version patch` (as prisma/prisma-cli#473 did).
4. The conformance exceptions cover the dev channel where the ORM and Composer packages still peer 0.12.2.
5. Built as if it ships; no release is cut in this change. The ORM's `init` change happens later in prisma/orm, using the field.

## Non-goals

- Changing the ORM's init (separate repository, after 0.12.3 publishes).
- Cutting a release.

## Acceptance criteria

- AC1: A command handler can read `ctx.cli.name` and `ctx.cli.version`, equal to what `createCli` was given.
- AC2: A test proves AC1 and fails against an engine without the change.
- AC3: `@prisma/cli-engine` is 0.12.3 and every consumer manifest pins it.
- AC4: The conformance check's dev-channel exceptions match the real pins (families peer 0.12.2, shell ships 0.12.3); no stale exceptions remain.
- AC5: The test harness (`createTestCli`) lets a test set the CLI's name and version.
