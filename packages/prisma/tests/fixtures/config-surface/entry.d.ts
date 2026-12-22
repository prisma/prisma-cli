import { Settings } from "./settings";

/** A comment that is not part of the surface. */
declare const define: <T extends Record<string, Settings>>(config: T) => T;

export { define, type Settings as Options };
