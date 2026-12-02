# Contributing

Thanks for helping improve the Prisma CLI.

This repository uses document-driven development. Product behavior belongs in
`docs/product` first, and implementation should follow those docs. If behavior
is unclear, update the relevant product doc before changing the command surface.

## Setup

Requirements:

- Node.js 24.11 or newer on the 24 line, or 26 or newer
- pnpm 10

Published packages support Node.js 22.18 or newer on the 22 line, 24.11 or newer on the 24 line, or 26 or newer (`engines.node` is `^22.18.0 || ^24.11.0 || >=26.0.0`, the same range as create-prisma and the projects it generates). The exception is `@prisma/cli-engine`, which keeps its own wider range until its next version; users never install it on its own. The repo develops and tests on 24 because the startup-isolation probe cannot run on Node 22; the reason is recorded in `packages/cli/tests/composer-isolation.test.ts`.

Install dependencies:

```bash
pnpm install
```

Run tests:

```bash
pnpm test
```

Build the CLI package:

```bash
pnpm build:cli
```

Run the local source CLI:

```bash
pnpm prisma --help
```

## Product Docs

The public docs index lives at `docs/README.md`.
The architecture entrypoint lives at `ARCHITECTURE.md`.

Read these before changing CLI behavior:

1. `docs/product/command-principles.md`
2. `docs/product/cli-style-guide.md`
3. `docs/product/output-conventions.md`
4. `docs/product/error-conventions.md`

The CLI must preserve the unified command model:

- Group commands by developer workflow, not product ownership.
- Do not add `orm`, `postgres`, or `compute` namespaces.
- Keep the canonical command shape as `prisma <group> <action>`.
- Keep stdout for machine-readable data and stderr for human-oriented status.

## Package Channels

Releases use `@prisma/cli` (exposing the `prisma-cli` binary) plus its
dependency `@prisma/cli-engine`, versioned in lockstep from the root
`package.json` on the Prisma 8 RC line (`8.0.0-rc.N`). A merged version-bump PR
publishes under the `next` dist-tag; `latest` moves when a maintainer promotes the
release with `promote.yml`; see `docs/oss/versioning.md`.

The `dev` dist-tag points at the latest successful `main` build, published as the next patch's prerelease (`8.0.1-dev.N` while releases are `8.0.0-rc.N`; see `docs/oss/versioning.md`). Commit traceability comes from npm provenance and the GitHub Actions run. Trusted same-repo pull requests receive pkg.pr.new preview comments for testing exact unmerged commits. Fork pull requests do not publish preview packages automatically. Preview publishing is best-effort and requires the pkg.pr.new GitHub App to be installed for this repository. Once that app is installed, set the repository variable `CLI_PR_PREVIEW_REQUIRED=true` to make preview publishing failures block CI.

Do not publish from a local checkout unless the release owner has explicitly
asked you to do so. Release publishing is intended to happen through the
configured `Publish to npm` GitHub Actions workflow.

## Pull Requests

The initial public contribution posture is issues first. Issues and feedback are
welcome. Pull requests should be tied to an existing issue or explicit
maintainer agreement before significant implementation work starts.

Before opening a pull request:

- Keep docs, help text, output, and tests aligned.
- Add focused tests for user-visible behavior changes.
- Run `pnpm test`.
- Run `pnpm build:cli` when touching package or build configuration.

Avoid adding undocumented aliases, shortcuts, or hidden behavior. The CLI should
have one clear happy path and stable structured output for automation.

## Community Standards

Please follow `CODE_OF_CONDUCT.md` in project spaces. Report security-sensitive
issues through `SECURITY.md`, not public GitHub issues.
