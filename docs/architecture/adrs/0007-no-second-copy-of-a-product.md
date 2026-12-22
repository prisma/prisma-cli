# ADR 0007 - `prisma` refuses a product command when the project has its own, separate copy of that product's packages

## Status

Accepted (2026-11-30). Amended in December 2026: the error's first advice is to update `prisma` with the project's Prisma packages, after the decisions on how an application lists `prisma` and how `prisma` is numbered (Consequences).

## Context

`prisma` is installed with its own copy of the packages its product commands run: `@prisma/orm-toolchain` and `@prisma/orm-framework` for Prisma ORM, and `@prisma/composer` (through `@prisma/composer-cli`) for Composer. An application installs `@prisma/orm-toolchain`, `@prisma/orm-framework` and `@prisma/composer` for itself too, and lists them in its own `package.json` (prisma/orm ADR 329).

A product command loads the project's `prisma.config.ts`. That file builds its values with the project's copy of those packages, and the command then reads them with the copy `prisma` brought. When the package manager installed one copy for both, nothing crosses between copies. When they are two installs, the command fails inside the product with an error that names neither:

```text
✘ [CONTRACT.SOURCE_LOAD_FAILED] Failed to resolve contract source
  why: Codec pg/bool@1 takes only values of pg/bool, and was handed an object no data type constructed.
```

It happens when the versions differ, and also when one version is installed twice, for example a global `prisma` used in a project that has its own.

[ADR 0004](0004-engine-version-pinning.md) left this case open: "CLI ↔ library version skew … needs its own owner".

## Decision

Before a product command that reads the project's config runs, the shell compares the copy of each package the project would load with the copy it would load itself. If they are different directories, the command stops with `CLI.SECOND_PACKAGE_COPY`, which names the package, both versions and both locations, and says how to get to one copy.

```text
project/
├── node_modules/@prisma/orm-toolchain            8.0.0-rc.24   ← what the project's config loads
└── node_modules/prisma
    └── node_modules/@prisma/orm-toolchain        8.0.0-rc.25   ← what this prisma would run
```

- **What is compared.** `@prisma/orm-toolchain` and `@prisma/orm-framework` for ORM and Composer commands, plus `@prisma/composer` for Composer commands. The comparison is of real directory paths, not versions: two installs of one version are still two copies.
- **Where the project's copy is looked for.** From the directory of the nearest `prisma.config.ts` at or above the current directory (the current directory when there is none, or the directory of the `--config` file), upward through `node_modules` folders to the repository boundary: the first directory with a `.git` entry, the limit config discovery has. A package not found in that range is not compared, so `prisma orm init` in an empty folder runs with the copies `prisma` brought. Only the nearest config counts: in a monorepo whose root config holds repository-wide settings and whose packages are on different ORM releases, a copy hoisted to the root belongs to another package and must not refuse this one.
- **When.** Before the project's config is loaded, so a config written for another release is never validated by the wrong toolchain. A run whose arguments contain no word that begins a product command never looks. A run that contains one by accident, as a value, looks and refuses nothing.
- **Which commands.** The ORM and Composer commands that read the project's config, and the two that load the project's packages without one: `prisma orm init` and `prisma lsp`. A product command that does neither, `prisma emulator list`, is not refused.
- **Where the check lives.** In the shell, not in the products and not in the engine.

The reason this is a refusal and not a warning: what a product command writes is read later by the application's own runtime. `contract emit`, migrations and generated files are written by the toolchain that runs the command and read by the release the application installed. A newer toolchain could write output an older runtime does not understand, even if it reads the older project perfectly. Making two copies exchange values safely would not be enough; the command has to be run by the project's own copy.

That reason is about different versions. One version installed twice would be harmless if the framework accepted values across copies, which it does not today. It is refused too: it fails today in the same way, and comparing locations and not version numbers keeps the rule to one sentence (one copy, or stop). If the ORM later accepts values across copies, that case can be allowed.

### How the shell refuses

The command tree keeps its shape ([R9, R12](../cli-engine-requirements.md)): the same paths, help and arguments. When the check finds a second copy, the shell builds the CLI with those commands' handlers swapped for one that raises the error, and with no preconditions, so the engine never loads the config for them. The shell decides which product is involved from the words in argv, before the engine parses it; a word that matches by accident costs a check that refuses nothing.

This is a workaround for a missing engine hook. The engine checks a command's preconditions, config included, before the handler, and offers the shell nothing between choosing the command and loading its config. Adding that hook is an engine release, which every product must then follow (ADR 0004). When the engine next changes for another reason, a hook there should replace the argv reading and the swapped handlers.

## Consequences

- A user who updates `prisma` past their project's ORM or Composer packages can no longer run those product commands in that project with it. They run the project's own `prisma`, or change the project's packages to the version their `prisma` uses. The error says which, with the versions. Since December 2026 the error first advises updating `prisma` and the project's Prisma packages together, with `prisma` listed with the same kind of range as the project's database package, or, when Composer is one of the packages that differ, with Composer, `prisma` and the ORM packages at exact versions (see the last item).
- A global `prisma` works in a project for platform commands, and for product commands only while the project has no copy of the product.
- The mismatch is reported once, with versions and paths, in place of a failure deep inside the product.
- A project that installs `prisma` beside its ORM and Composer packages at the versions that `prisma` uses gets one copy of each from npm, pnpm, Yarn (node-modules linker) and Bun (checked with real installs of `prisma` 8.0.0-rc.36 on 2026-11-30), so its own `prisma` is not refused. This was not true under Yarn 4 from 8.0.0-rc.43 to rc.45: `prisma` listed `@prisma/management-api-sdk` at an exact version and Composer's packages listed a caret, so Yarn installed two versions of it. Once Composer 0.43.0 added `@prisma/compute-sdk`, which has the SDK as a peer, Yarn also installed two copies of `@prisma/orm-toolchain`, and `prisma orm init` was refused in a new project. `prisma` now lists the SDK with a caret ([ADR 0004](0004-engine-version-pinning.md)), and pull request CI runs `prisma orm init` under Yarn 4 and requires one copy of each package compared here. A Yarn project whose lockfile already holds two SDK versions can still be refused after an update; `yarn dedupe @prisma/management-api-sdk` brings it back to one copy.
- `@prisma/cli-engine` is not compared. An application does not list the engine, so from the project it is found only where the package manager happens to hoist it (under pnpm it is not found at all). A development build installs two engine copies on purpose while the products catch up to a new engine (ADR 0004). And when the toolchain is one copy, the engine it resolves is one copy too.
- The check can miss a second copy, and the command then fails as it did before this decision:
  - a copy above the repository boundary, which the project's config can still import;
  - a config further up the chain than the nearest one, or one a `parent` key names, that loads the packages from its own directory;
  - a file the config points to in another directory, most often the contract source, which loads the packages from where it is;
  - a project that does not list the packages itself under pnpm, where they are not reachable from the project's directory (applications list them since prisma/orm ADR 329);
  - Yarn Plug'n'Play, which has no `node_modules` folders;
  - a package folder the check cannot read. Any file-system error counts as "not found", because the check must never break a command that would otherwise work.
- What a user is promised when they update was left unwritten here. Decided on 2026-12-15: `prisma` keeps pinning the ORM and Composer packages exactly ([ADR 0004](0004-engine-version-pinning.md)); an application lists `prisma` with the same kind of range as its database package, `^` for a GA database and `~` below GA, so that the ORM and `prisma` are updated together; and every ORM or Composer release has a `prisma` release carrying it, made installable at the same time: each is published under `next`, and `latest` moves for the three together. Until that `prisma` release is out, an update that moves the ORM is refused with this error. A range inside `prisma` was rejected: `~` does not help GA applications, which use `^` and move across minors, and `^` would let `prisma` run an ORM newer than it was built with. Decided on 2026-12-16: from release 8.0, `prisma` takes the ORM's major and minor version, and its patch counts its own releases, so a range on `prisma` moves with the same range on the ORM. Composer stays at `0.x` until it is GA (Composer ADR-0072), so until then an application that uses Composer lists Composer, `prisma` and its ORM packages at exact versions. One command promotes the ORM, Composer and `prisma` to `latest` in turn ([versioning](../../oss/versioning.md)).

## Alternatives considered

- **Run the project's copy of the toolchain, at whatever version it is.** This was the first design: updating `prisma` would then never lock a user out. It needs the shell's engine to run command objects built by another engine copy, which ADR 0004 does not support, and stand-in commands for the ones an older toolchain lacks. It adds a supported second version, which is the problem again in another place.
- **Make framework values work across copies**, by recognising them by shape. Worth doing in the ORM for its own reasons, but it does not address what a newer toolchain writes for an older runtime.
- **A check inside the products for two loaded copies.** It existed in the ORM as `RUNTIME.MULTIPLE_ORM_COPIES` and was removed: Composer's deploy loads a second ORM copy on purpose and every Composer service that used the ORM crashed on start.
- **A Node module hook that shares one copy.** The CLI also runs on Bun and Deno.
- **Compare versions only.** One version installed twice fails the same way.
- **Find the project's copy with Node's own resolution.** It returns real paths, so the repository boundary could not be applied to where the package was found, and a stray `node_modules` in a home directory would refuse `prisma orm init` in every new folder below it.
