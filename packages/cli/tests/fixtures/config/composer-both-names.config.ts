import { definePrismaConfig } from "@prisma/cli-engine";

export default definePrismaConfig({
  deploy: { extensions: [] },
  composer: { extensions: [] },
  parent: false,
});
