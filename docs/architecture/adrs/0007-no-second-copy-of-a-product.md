# ADR 0007 - `prisma` refuses a product command when the project has its own copy of that product

## Status

Accepted (2026-11-30).

## Context

`prisma` is installed with its own copy of each product it mounts: `@prisma/orm-toolchain` and `@prisma/orm-framework` for Prisma ORM, `@prisma/composer-cli` and `@prisma/composer` for Composer. An application installs the same packages for itself, and lists them in its own `package.json` (prisma/orm ADR 329).

A product command loads the project's `prisma.config.ts`. That file builds its values with the project's copy of the product, and the command then reads them with the copy `prisma` brought. When the two are one install, nothing is exchanged between copies. When they are two installs, the command fails inside the product with an error that names neither copy:

```text
✘ [CONTRACT.SOURCE_LOAD_FAILED] Failed to resolve contract source
  why: Codec pg/bool@1 takes only values of pg/bool, and was handed an object no data type constructed.
```

It happens when the versions differ, and also when the same version is installed twice, for example a global `prisma` used in a project that has its own.

[ADR 0004](0004-engine-version-pinning.md) left this case open: "CLI ↔ library version skew … needs its own owner".

## Decision

Before an ORM or Composer command runs, the shell compares the copy of each product package the project would load with the copy it would load itself. If they are different directories, the command stops with `CLI.SECOND_PACKAGE_COPY`, which names the package, both versions and both locations, and says how to get to one copy.

```text
project/
├── node_modules/@prisma/orm-toolchain   8.0.0-rc.24   ← what the project's config loads
└── node_modules/prisma
    └── node_modules/@prisma/orm-toolchain   8.0.0-rc.25   ← what prisma would run
```

- **What is compared.** `@prisma/orm-toolchain` and `@prisma/orm-framework` for both families, plus `@prisma/composer` for Composer commands. The comparison is of real directory paths, not versions: two installs of one version are still two copies.
- **Where the project's copy is looked for.** From the current directory, or the directory of the `--config` file, upward through `node_modules` folders to the repository boundary (the first directory with a `.git` entry), the same limit config discovery has. A package found nowhere in that range has no second copy, so `prisma orm init` in an empty folder runs with the copies `prisma` brought.
- **When.** Before the project's config is loaded, so a config written for another release is never validated by the wrong toolchain. Only for ORM and Composer commands: `prisma auth login` and the other platform commands never look.
- **Where the check lives.** In the shell, not in the products and not in the engine. The command tree is still the one the shell was built with ([R12](../cli-engine-requirements.md)); a refused command keeps its help.

The reason this is a refusal and not a warning: what a product command writes is read later by the application's own runtime. `contract emit`, migrations and generated files are written by the toolchain that runs the command and read by the release the application installed. A newer toolchain could write output an older runtime does not understand, even if it reads the older project perfectly. So making two copies exchange values safely would not be enough; the command has to be run by the project's own release.

## Consequences

- A user who updates `prisma` past their project's ORM or Composer release can no longer run product commands in that project with it. They run the project's own `prisma`, or move the project and `prisma` to one release. The error says which.
- A global `prisma` works in a project only for platform commands, and for product commands when the project has no copy of the product yet.
- The mismatch is reported once, with versions and paths, in place of a failure deep inside the product.
- `@prisma/cli-engine` is not compared. An application does not list the engine, a development build installs two engine copies on purpose while the products catch up to a new engine (ADR 0004), and when the toolchain is one copy the engine it resolves is one copy too.
- Under Yarn Plug'n'Play there are no `node_modules` folders, so the check finds no project copy and the command runs as it did before this decision.
- Which `prisma` and Composer releases work with which ORM releases is still unwritten. It needs a compatibility policy of its own, as the ORM has.

## Alternatives considered

- **Run the project's copy of the toolchain, at whatever version it is.** This was the first design: updating `prisma` would then never lock a user out. It needs the shell's engine to run command objects built by another engine copy, which ADR 0004 does not support, and stand-in commands for the ones an older toolchain lacks. It adds a supported second version, which is the problem again in another place.
- **Make framework values work across copies**, by recognising them by shape. Worth doing in the ORM for its own reasons, but it does not address what a newer toolchain writes for an older runtime.
- **A check inside the products for two loaded copies.** It existed in the ORM as `RUNTIME.MULTIPLE_ORM_COPIES` and was removed: Composer's deploy loads a second ORM copy on purpose and every Composer service that used the ORM crashed on start.
- **A Node module hook that shares one copy.** The CLI also runs on Bun and Deno.
- **Compare versions only.** The same version installed twice fails the same way.
