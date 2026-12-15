# Architecture Decisions

Architecture Decision Records capture public decisions that contributors need to
understand before changing the CLI.

Keep ADRs short and focused. Add one when a decision changes command shape,
package identity, output contracts, error contracts, release preparation, or
long-term architecture boundaries.

## Index

| ADR | Status | Decision |
| --- | --- | --- |
| [0001](0001-preview-package-and-publishing.md) | Accepted | Use `@prisma/cli` latest for official beta releases, `dev` for integrated main builds, and PR previews for trusted unmerged work. |
| [0002](0002-workflow-command-model.md) | Accepted | Group commands by developer workflow using `prisma <group> <action>`. |
| [0003](0003-structured-output-and-errors.md) | Accepted | Treat structured output and stable error codes as public contracts. |
| [0004](0004-engine-version-pinning.md) | Accepted | One engine per install: product CLI packages declare the engine as an exact peer, product libraries carry no engine relationship. |
| [0005](0005-config-sections-declare-their-shape.md) | Accepted | A command family declares its config section once as a schema with `path` fields; the engine derives validation, diagnostics, and path resolution from it. |
| [0006](0006-consent-as-a-statement.md) | Accepted | A command declares the statements it may ask for; the engine parses their flags for that command only and asks for them as consents a human answers by typing the statement. |
| [0007](0007-no-second-copy-of-a-product.md) | Accepted | `prisma` refuses an ORM or Composer command when the project has its own, separate copy of that product's packages, naming both copies. |
| [0008](0008-what-scripts-may-depend-on.md) | Proposed | What a script may depend on in `prisma` (flags, exit codes, JSON, data lines, files) and the one set of rules every command's output follows. |

## ADR Template

```md
# ADR NNNN - Title

## Status

Accepted

## Context

What problem forced the decision?

## Decision

What will the project do?

## Consequences

What does this make easier, harder, or explicitly out of scope?
```
