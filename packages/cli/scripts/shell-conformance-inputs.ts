// The shell lists the framework so it does not rely on the toolchain
// bringing it (the toolchain peers on it from the ORM release after
// 8.0.0-rc.25). The shell's own code never imports it.
//
// @prisma/composer-prisma-cloud names @prisma/orm-postgres as a peer and
// imports it when it loads, so the shell lists it for the `deploy` of a
// repository with no Composer config. The shell's own code never imports it.
// @prisma/orm-postgres in turn names @prisma/orm-family-sql and
// @prisma/orm-target-postgres as exact-version peers, so the shell lists
// them too, at the toolchain's version, so all of them move together.
export const SHELL_ALLOWED_UNIMPORTED: readonly string[] = [
  "@prisma/orm-family-sql",
  "@prisma/orm-framework",
  "@prisma/orm-postgres",
  "@prisma/orm-target-postgres",
];
