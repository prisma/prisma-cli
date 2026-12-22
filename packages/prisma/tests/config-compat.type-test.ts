/**
 * The configs above the `@ts-expect-error` cases are ones applications have
 * already written. Once a release from 8.0 onwards accepts one, it must compile
 * until Prisma 9: add configs, but never edit or remove one to make a change
 * pass.
 */
import { definePrismaConfig, type ServiceConfig } from "prisma/config";

declare const text: string;
declare const count: number;
declare const anything: unknown;
declare const section: { readonly contract: string; run(): Promise<void> };

export const empty = definePrismaConfig({});

export const productSections = definePrismaConfig({
  orm: section,
  deploy: () => section,
  skills: { agents: ["claude"] },
});

export const formerDeployName = definePrismaConfig({ composer: section });

export const untypedSections = definePrismaConfig({
  orm: anything,
  deploy: anything,
  composer: anything,
  skills: anything,
});

export const root = definePrismaConfig({ parent: false });

export const child = definePrismaConfig({ parent: "../prisma.config.ts" });

export const everyServiceField = definePrismaConfig({
  service: {
    install: text,
    build: text,
    start: text,
    static: text,
    port: count,
  },
});

export const noBuildStep = definePrismaConfig({ service: { build: null } });

export const emptyService = definePrismaConfig({ service: {} });

export const explicitType = definePrismaConfig<{ service: ServiceConfig }>({
  service: {},
});

export const annotated: ServiceConfig = {
  install: text,
  build: text,
  start: text,
  static: text,
  port: count,
};
export const annotatedNoBuildStep: ServiceConfig = { build: null };

export const assembled: ServiceConfig = {};
assembled.install = text;
assembled.build = null;
assembled.start = text;
assembled.static = text;
assembled.port = count;

export const fromAnnotated = definePrismaConfig({
  orm: section,
  service: annotated,
});

export const marker: number = empty.$prismaConfig;
export const contract: string = productSections.orm.contract;
export const agents: string[] = productSections.skills.agents;
export const install: string = everyServiceField.service.install;
export const port: number = everyServiceField.service.port;
export const service: ServiceConfig = fromAnnotated.service;

/**
 * These prove that the types are not `any`. No application depends on them,
 * so change one when `prisma/config` deliberately accepts more.
 */

// @ts-expect-error a config is required
definePrismaConfig();
// @ts-expect-error a config is an object
definePrismaConfig(count);
// @ts-expect-error `service` is an object
definePrismaConfig({ service: count });
// @ts-expect-error `install` is typed
definePrismaConfig({ service: { install: Symbol() } });
// @ts-expect-error `build` is typed
definePrismaConfig({ service: { build: Symbol() } });
// @ts-expect-error `start` is typed
definePrismaConfig({ service: { start: Symbol() } });
// @ts-expect-error `static` is typed
definePrismaConfig({ service: { static: Symbol() } });
// @ts-expect-error `port` is typed
definePrismaConfig({ service: { port: Symbol() } });
// @ts-expect-error an unknown field is refused
export const unknownField: ServiceConfig = { notAField: text };
// @ts-expect-error the result has only the sections it was given
empty.notASection;
// @ts-expect-error the marker is typed
export const wrongMarker: symbol = empty.$prismaConfig;
