/**
 * The browser side of `prisma studio`. scripts/build-studio-assets.mjs
 * bundles this file, React and @prisma/studio-core's UI into
 * dist/studio/studio.js and dist/studio/studio.css; the command's local
 * server serves them and answers the BFF requests Studio sends to /bff.
 *
 * Not part of the CLI's TypeScript project: it runs in a browser, so
 * tsconfig.json leaves it out and esbuild compiles it.
 */
import type { Adapter } from "@prisma/studio-core/data";
import { createStudioBFFClient } from "@prisma/studio-core/data/bff";
import { createMySQLAdapter } from "@prisma/studio-core/data/mysql-core";
import { createPostgresAdapter } from "@prisma/studio-core/data/postgres-core";
import { createSQLiteAdapter } from "@prisma/studio-core/data/sqlite-core";
import { Studio } from "@prisma/studio-core/ui";
import "@prisma/studio-core/ui/index.css";
import { createRoot } from "react-dom/client";

const root = document.getElementById("root");
if (root === null) {
  throw new Error("Prisma Studio: the page has no #root element.");
}

// The server names the database's provider on the root element.
const executor = createStudioBFFClient({ url: "/bff" });
const ADAPTERS: Record<string, () => Adapter> = {
  postgres: () => createPostgresAdapter({ executor }),
  mysql: () => createMySQLAdapter({ executor }),
  sqlite: () => createSQLiteAdapter({ executor }),
};
const createAdapter = ADAPTERS[root.dataset.provider ?? ""];
if (createAdapter === undefined) {
  throw new Error(
    `Prisma Studio: unknown database provider "${root.dataset.provider}".`,
  );
}

// No StrictMode: Studio's SQL editor never settles a run under it
// (prisma/studio PRS-1359).
createRoot(root).render(<Studio adapter={createAdapter()} />);
