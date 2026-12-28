/** The text of an existing prisma.config.ts after `postgres create --service` adds a database to it. */
import { describe, expect, it } from "vitest";
import {
  addDatabase,
  addDeploySection,
  appDeclaration,
  parseConfig,
} from "../src/commands/postgres/config-edit";
import type { DatabaseEntry } from "../src/commands/postgres/config-file";

const DATABASE: DatabaseEntry = {
  key: "orders",
  id: "orders",
  migrate: undefined,
};

function withDatabase(text: string, database = DATABASE): string {
  const declaration = appDeclaration(parseConfig(text));
  if (declaration.kind !== "list") {
    throw new Error(declaration.problem);
  }
  const edited = addDatabase(declaration.source, declaration.list, database);
  const again = appDeclaration(parseConfig(edited));
  expect(again.kind === "list" && again.entries.at(-1)).toMatchObject({
    template: "prismaPostgres",
    ...database,
  });
  return edited;
}

/** A file whose list is the text between the braces of `config("shop", { ... })`. */
function shop(
  list: string,
  imports = "config, prismaPostgres, service",
): string {
  return `import { ${imports} } from "@prisma/composer-prisma-cloud/control";
import { definePrismaConfig } from "prisma/config";

export default definePrismaConfig({
  deploy: config("shop", {${list}}),
});
`;
}

describe("adding an entry to the list", () => {
  it.each([
    [
      "after a trailing comma",
      '\n    web: service({ start: "a" }),\n  ',
      '\n    web: service({ start: "a" }),\n    orders: prismaPostgres(),\n  ',
    ],
    [
      "with the comma that is missing",
      '\n    web: service({ start: "a" })\n  ',
      '\n    web: service({ start: "a" }),\n    orders: prismaPostgres(),\n  ',
    ],
    [
      "after a comment on the last entry's line",
      '\n    web: service({ start: "a" }), // The site, at /.\n  ',
      '\n    web: service({ start: "a" }), // The site, at /.\n    orders: prismaPostgres(),\n  ',
    ],
    [
      "between the last entry and its comment, when the comma is missing",
      '\n    web: service({ start: "a" }) // The site.\n  ',
      '\n    web: service({ start: "a" }), // The site.\n    orders: prismaPostgres(),\n  ',
    ],
    [
      "after a comment that ends on a later line",
      '\n    web: service({ start: "a" }), /* The\n    site. */\n  ',
      '\n    web: service({ start: "a" }), /* The\n    site. */\n    orders: prismaPostgres(),\n  ',
    ],
    [
      "before a comment on a line of its own",
      '\n    web: service({ start: "a" }),\n    // cache: bucket(),\n  ',
      '\n    web: service({ start: "a" }),\n    orders: prismaPostgres(),\n    // cache: bucket(),\n  ',
    ],
    [
      "on the same line",
      ' web: service({ start: "a" }) ',
      ' web: service({ start: "a" }), orders: prismaPostgres() ',
    ],
    [
      "on the same line, after a trailing comma",
      ' web: service({ start: "a" }), ',
      ' web: service({ start: "a" }), orders: prismaPostgres(), ',
    ],
    [
      "after an entry of several lines that ends on the closing brace's line",
      ' web: service({\n    start: "a",\n  }) ',
      ' web: service({\n    start: "a",\n  }), orders: prismaPostgres() ',
    ],
    [
      "with the file's indentation",
      '\n\t\t"web": service({ start: "a" }),\n\t',
      '\n\t\t"web": service({ start: "a" }),\n\t\torders: prismaPostgres(),\n\t',
    ],
  ])("%s", (_, before, after) => {
    expect(withDatabase(shop(before))).toBe(shop(after));
  });

  it("breaks a long entry with the file's own indentation", () => {
    const text = shop('\n      web: service({ start: "a" }),\n  ');
    const database = {
      key: "database",
      id: "appDb",
      migrate:
        'npx prisma db migrate --to production --db "$DATABASE_URL" --config prisma.config.ts',
    };
    expect(withDatabase(text, database)).toContain(`,
      database: prismaPostgres({
          id: "appDb",
          migrate: 'npx prisma db migrate --to production --db "$DATABASE_URL" --config prisma.config.ts',
      }),
  }),
`);
  });

  it("keeps Windows line breaks", () => {
    const text = shop(
      '\n    web: service({ start: "a" })\n  ',
      "config, service",
    );
    expect(withDatabase(text.replaceAll("\n", "\r\n"))).toBe(
      withDatabase(text).replaceAll("\n", "\r\n"),
    );
  });

  it("uses the file's quotes", () => {
    const text = shop('\n    web: service({ start: "a" }),\n  ').replaceAll(
      '"',
      "'",
    );
    expect(withDatabase(text, { ...DATABASE, id: "appDb" })).toContain(
      "    orders: prismaPostgres({ id: 'appDb' }),\n",
    );
  });
});

describe("importing prismaPostgres", () => {
  const list = '\n    web: service({ start: "a" }),\n  ';
  const imported = (text: string) =>
    withDatabase(text).split("\nexport default")[0];

  it.each([
    ["config, service", "config, prismaPostgres, service"],
    ["config, bucket", "config, bucket, prismaPostgres"],
    ["config, prismaPostgres", "config, prismaPostgres"],
    [
      "config, type ServiceOptions",
      "config, prismaPostgres, type ServiceOptions",
    ],
  ])("changes { %s } to { %s }", (before, after) => {
    const text = shop(list, before).replace(
      "web: service(",
      before.includes("service") ? "web: service(" : "web: config(",
    );
    expect(imported(text)).toBe(shop(list, after).split("\nexport default")[0]);
  });

  it("adds a line to an import of several lines", () => {
    const text = shop(list, "\n  config,\n  service,\n");
    expect(imported(text)).toContain(
      "import { \n  config,\n  prismaPostgres,\n  service,\n }",
    );
  });

  it("calls it by the name the file gives it", () => {
    const text = shop(list, "config, prismaPostgres as postgres, service");
    expect(withDatabase(text)).toContain("    orders: postgres(),\n");
  });
});

describe("adding a deploy section", () => {
  const SERVICE = { install: null, build: null, start: "node server.js" };
  const section = (text: string) => {
    const source = parseConfig(text);
    if (source === undefined) {
      throw new Error("the test's config does not parse");
    }
    const edited = addDeploySection(source, "shop", SERVICE, DATABASE);
    return "text" in edited ? edited.text : edited.problem;
  };

  it("puts it after the other sections, in the file's style", () => {
    expect(
      section(`// @ts-check

import orm from './orm'
import { definePrismaConfig } from 'prisma/config'

export default definePrismaConfig({
    orm // The contract.
})
`),
    ).toBe(`// @ts-check

import { config, prismaPostgres, service } from '@prisma/composer-prisma-cloud/control'
import orm from './orm'
import { definePrismaConfig } from 'prisma/config'

export default definePrismaConfig({
    orm, // The contract.
    deploy: config('shop', {
        web: service({ install: null, build: null, start: 'node server.js' }),
        orders: prismaPostgres(),
    }),
})
`);
  });

  it("imports after the other imports when a comment belongs to the first one", () => {
    expect(
      section(`// Loads .env first.
import "dotenv/config";
import { definePrismaConfig } from "prisma/config";

export default definePrismaConfig({ skills: {} });
`),
    ).toBe(`// Loads .env first.
import "dotenv/config";
import { definePrismaConfig } from "prisma/config";
import { config, prismaPostgres, service } from "@prisma/composer-prisma-cloud/control";

export default definePrismaConfig({ skills: {}, deploy: config("shop", {
  web: service({ install: null, build: null, start: "node server.js" }),
  orders: prismaPostgres(),
}) });
`);
  });

  it.each([
    [
      "The service section has comments or code that moving its settings would lose.",
      'service: { start: "a" /* why */ }',
    ],
    [
      "The service section has comments or code that moving its settings would lose.",
      "service: { start: command }",
    ],
    [
      "The file does not give definePrismaConfig() a list of sections written in place.",
      "...shared",
    ],
  ])("is refused: %s", (problem, sections) => {
    expect(
      section(`import { definePrismaConfig } from "prisma/config";
export default definePrismaConfig({ ${sections} });
`),
    ).toBe(problem);
  });
});
