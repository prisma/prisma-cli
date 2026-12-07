/**
 * The browser side of `prisma studio`. scripts/build-studio-assets.mjs
 * bundles this file, React and @prisma/studio-core's UI into
 * dist/studio/studio.js and dist/studio/studio.css; the command's local
 * server serves them and answers the BFF requests Studio sends to /bff.
 *
 * Not part of the CLI's TypeScript project: it runs in a browser, so
 * tsconfig.json leaves it out and esbuild compiles it.
 */
import { createStudioBFFClient } from "@prisma/studio-core/data/bff";
import { createPostgresAdapter } from "@prisma/studio-core/data/postgres-core";
import { Studio } from "@prisma/studio-core/ui";
import "@prisma/studio-core/ui/index.css";
import { createRoot } from "react-dom/client";

const executor = createStudioBFFClient({ url: "/bff" });
const adapter = createPostgresAdapter({ executor });

const root = document.getElementById("root");
if (root === null) {
  throw new Error("Prisma Studio: the page has no #root element.");
}

// No StrictMode: Studio's SQL editor never settles a run under it
// (prisma/studio PRS-1359).
createRoot(root).render(<Studio adapter={adapter} />);
