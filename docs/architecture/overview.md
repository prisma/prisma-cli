# Prisma CLI Architecture Overview

The Prisma CLI is the future unified command-line interface for Prisma. The
current implementation focuses on app workflows, but the command model must keep
room for schema, database, and migration workflows.

Product behavior lives in [docs/product](../product). This document explains how
the implementation is organized so contributors know where changes belong.

## Architecture At A Glance

```mermaid
flowchart TD
  Bin["bin.ts"] --> Main["main.ts"]
  Main --> Cli["cli.ts"]
  Cli --> Engine["@prisma/cli-engine"]
  Engine --> Handlers["commands/<group>/<command>.ts"]
  Handlers --> Operations["controllers/*, lib/*, adapters/*"]
  Handlers --> Presentations["ctx.present(...) blocks"]
```

## Command Flow

1. `packages/cli/src/bin.ts` starts the Node process and calls `main`.
2. `packages/cli/src/main.ts` first checks for a second copy of a Prisma package (`second-copy.ts`): when argv names an ORM or Composer command and the project has its own copy of a package that command loads, other than the copy this CLI loads (looked for from the directory of the config file the command would read first), that family's refused commands are mounted as stand-ins with the same help and arguments that fail with `CLI.SECOND_PACKAGE_COPY`, before the project's config is read. If the check itself fails, nothing is refused. It then builds the CLI, runs the update check, hands the engine a runtime assembled from `process`, and after the command has run prints the notices: that a new app has Prisma 7's client, and that agent skills are out of date. The skills notice is left out after a run with refused commands, because it can evaluate the project's config.
3. `packages/cli/src/cli.ts` mounts every command and command family.
4. The engine parses argv, decides interactivity and credentials, dispatches
   the handler, and renders its result.
5. `commands/<group>/<command>.ts` defines one command: its flags, its help, and a
   handler that returns a presented result.
6. `controllers/*`, `lib/*`, and `adapters/*` are the operation layer: project
   resolution, environment variables, local state, and platform API calls.
7. Handlers describe output as presentation blocks; the engine owns the bytes.

## Contributor Boundaries

- Command files should describe the CLI grammar, not own product behavior.
- Handlers should orchestrate one command path and stay thin.
- Adapters and client modules should own filesystem, state, auth, and platform
  boundaries.
- The engine owns terminal and JSON rendering; handlers describe blocks.

When behavior is unclear, update the relevant product doc before changing code.

## Provider And Client Boundaries

Remote platform access should stay behind adapter or client modules. Command
definitions and handlers should not depend on a concrete provider
implementation.

Local state boundaries are also explicit:

- `.prisma/local.json` stores the linked project ID (a gitignored local pin, not a committed config file). Commands find it by walking up from the current directory to the nearest `.prisma/local.json`, so a link covers every directory below it, including directories above the repository; a `.prisma/` directory without that file, such as one holding only a deploy copy, does not stop the walk. The CLI state folder `.prisma/cli` sits beside the link it caches.
- `.prisma/skills.json` stores whether the agent-skills staleness check is silenced for this project (written by `skills sync --disable`).
- Active branch and app selection are local CLI state.
- Secret values must not be printed in human output or structured output.

## Public Beta Constraints

The beta package should remain small and predictable:

- The implemented command groups are `auth`, `project`, `branch`, and `app`.
- The CLI must not introduce product-specific namespaces.
- `local` is local CLI context only, not a branch or deploy target.
- `production` is a protected durable branch and requires explicit intent.
- Every other named branch is preview by default.

The mounted command tree in `packages/cli/src/cli.ts` is the
authoritative command surface.
