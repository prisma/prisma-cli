/**
 * Compares two JSON Schemas that describe output, as a reader of that
 * output sees them. Handles the parts of JSON Schema the engine's
 * generator emits; any other keyword that differs is reported for a
 * person to check, never passed silently.
 *
 * Every `enum` and `const` is a closed set. An open set is a string with
 * no `enum`, as the engine's own open sets are.
 */

export type JsonSchema = boolean | { readonly [keyword: string]: unknown };

export type SchemaChangeKind =
  | "schema-property-removed"
  | "schema-type-changed"
  | "schema-property-made-required"
  | "schema-property-made-optional"
  | "schema-value-added"
  | "schema-variant-added"
  | "schema-needs-manual-check"
  | "schema-property-added"
  | "schema-value-removed"
  | "schema-variant-removed"
  | "schema-variant-split-out";

export interface SchemaChange {
  readonly kind: SchemaChangeKind;
  /** Where in the output: `$.spaces[].name`, `$(ok=false).error`. */
  readonly at: string;
  readonly summary: string;
  readonly old?: unknown;
  readonly new?: unknown;
}

export const BREAKING_SCHEMA_CHANGES = [
  "schema-property-removed",
  "schema-type-changed",
  "schema-property-made-required",
  "schema-property-made-optional",
  "schema-value-added",
  "schema-variant-added",
] as const satisfies readonly SchemaChangeKind[];

/** Keywords that carry text for people, or name the dialect. */
const ANNOTATIONS = new Set([
  "description",
  "title",
  "$schema",
  "$comment",
  "$id",
  "examples",
  "default",
]);

const HANDLED = new Set([
  "type",
  "enum",
  "const",
  "properties",
  "required",
  "items",
  "anyOf",
  "oneOf",
  "$ref",
  "$defs",
  "additionalProperties",
  "pattern",
]);

/** Every keyword this comparison compares, or ignores as an annotation.
 *  A schema meant for this comparison uses no other: a schema generator
 *  checks its output against this set. */
export const COMPARED_KEYWORDS: ReadonlySet<string> = new Set([
  ...HANDLED,
  ...ANNOTATIONS,
]);

type Node = { readonly [keyword: string]: unknown };

interface Context {
  readonly oldRoot: JsonSchema;
  readonly newRoot: JsonSchema;
  readonly visited: Set<string>;
  readonly changes: SchemaChange[];
}

export function compareSchemas(
  oldSchema: JsonSchema,
  newSchema: JsonSchema,
): SchemaChange[] {
  const context: Context = {
    oldRoot: oldSchema,
    newRoot: newSchema,
    visited: new Set(),
    changes: [],
  };
  compareNode(oldSchema, newSchema, "$", context);
  return context.changes;
}

function compareNode(
  oldSchema: unknown,
  newSchema: unknown,
  at: string,
  context: Context,
): void {
  if (alreadyCompared(oldSchema, newSchema, context)) return;
  const oldNode = resolve(oldSchema, context.oldRoot);
  const newNode = resolve(newSchema, context.newRoot);
  if (!isNode(oldNode) || !isNode(newNode)) {
    if (!sameSchema(oldSchema, newSchema, context)) {
      manual(
        context,
        at,
        "a $ref outside $defs, or a schema that is true or false, changed",
        oldSchema,
        newSchema,
      );
    }
    return;
  }

  const oldIsUnion = isUnion(oldNode);
  const newIsUnion = isUnion(newNode);
  if (oldIsUnion && newIsUnion) {
    compareShape(withoutUnion(oldNode), withoutUnion(newNode), at, context);
  } else if (oldIsUnion || newIsUnion) {
    const unionNode = oldIsUnion ? oldNode : newNode;
    if (hasConstraints(withoutUnion(unionNode))) {
      manual(
        context,
        at,
        "keywords beside a choice of shapes changed",
        oldNode,
        newNode,
      );
      return;
    }
  }
  if (oldIsUnion || newIsUnion) {
    compareUnions(variantsOf(oldNode), variantsOf(newNode), at, context);
    return;
  }
  compareShape(oldNode, newNode, at, context);
}

function compareShape(
  oldNode: Node,
  newNode: Node,
  at: string,
  context: Context,
): void {
  const oldTypes = typesOf(oldNode);
  const newTypes = typesOf(newNode);
  if (!deepEqual(oldTypes, newTypes)) {
    context.changes.push({
      kind: "schema-type-changed",
      at,
      summary: "the value's type changed",
      old: oldTypes,
      new: newTypes,
    });
    return;
  }

  compareValueSets(oldNode, newNode, at, context);
  compareProperties(oldNode, newNode, at, context);
  comparePatterns(oldNode, newNode, at, context);

  if (oldNode.items !== undefined && newNode.items !== undefined) {
    compareNode(oldNode.items, newNode.items, `${at}[]`, context);
  } else if (!deepEqual(oldNode.items, newNode.items)) {
    manual(
      context,
      at,
      "an array's items were added or removed",
      oldNode.items,
      newNode.items,
    );
  }

  const oldExtra = extraProperties(oldNode);
  const newExtra = extraProperties(newNode);
  if (oldExtra !== "any" && newExtra !== "any") {
    compareNode(oldExtra, newExtra, `${at}.*`, context);
  } else if (oldExtra !== newExtra) {
    manual(
      context,
      at,
      "additionalProperties changed",
      oldNode.additionalProperties,
      newNode.additionalProperties,
    );
  }

  const keywords = new Set([...Object.keys(oldNode), ...Object.keys(newNode)]);
  for (const keyword of keywords) {
    if (HANDLED.has(keyword) || ANNOTATIONS.has(keyword)) continue;
    if (!sameSchema(oldNode[keyword], newNode[keyword], context)) {
      manual(
        context,
        at,
        `"${keyword}" changed, which this check cannot compare`,
        oldNode[keyword],
        newNode[keyword],
      );
    }
  }
}

function compareValueSets(
  oldNode: Node,
  newNode: Node,
  at: string,
  context: Context,
): void {
  const oldValues = valuesOf(oldNode);
  if (oldValues === undefined) return;
  const newValues = valuesOf(newNode);
  if (newValues === undefined) {
    context.changes.push({
      kind: "schema-value-added",
      at,
      summary: "the value is no longer limited to a fixed set",
      old: oldValues,
    });
    return;
  }
  const added = newValues.filter(
    (value) => !oldValues.some((old) => deepEqual(old, value)),
  );
  const removed = oldValues.filter(
    (value) => !newValues.some((now) => deepEqual(now, value)),
  );
  if (added.length > 0) {
    context.changes.push({
      kind: "schema-value-added",
      at,
      summary: `the closed set of values gained ${added.map((v) => JSON.stringify(v)).join(", ")}`,
      old: oldValues,
      new: newValues,
    });
  }
  if (removed.length > 0) {
    context.changes.push({
      kind: "schema-value-removed",
      at,
      summary: `the set of values lost ${removed.map((v) => JSON.stringify(v)).join(", ")}`,
      old: oldValues,
      new: newValues,
    });
  }
}

/**
 * A pattern that only excludes more known values, in the form the
 * engine's generator writes for "any kind but these", accepts less, which
 * a reader can only welcome. Any other change is for a person to check.
 */
function comparePatterns(
  oldNode: Node,
  newNode: Node,
  at: string,
  context: Context,
): void {
  if (deepEqual(oldNode.pattern, newNode.pattern)) return;
  const oldExcluded = excludedValues(oldNode.pattern);
  const newExcluded = excludedValues(newNode.pattern);
  if (
    oldExcluded !== undefined &&
    newExcluded !== undefined &&
    oldExcluded.every((value) => newExcluded.includes(value))
  ) {
    return;
  }
  manual(
    context,
    at,
    `"pattern" changed, which this check cannot compare`,
    oldNode.pattern,
    newNode.pattern,
  );
}

const EXCLUSION = /^\^\(\?!\(\?:([\w|-]+)\)\$\)$/;

function excludedValues(pattern: unknown): string[] | undefined {
  if (typeof pattern !== "string") return undefined;
  return EXCLUSION.exec(pattern)?.[1]?.split("|");
}

/**
 * A property added to output is compatible whether or not it is
 * required: a reader ignores fields it does not know.
 */
function compareProperties(
  oldNode: Node,
  newNode: Node,
  at: string,
  context: Context,
): void {
  const oldProperties = recordOf(oldNode.properties);
  const newProperties = recordOf(newNode.properties);
  const oldRequired = new Set(stringsOf(oldNode.required));
  const newRequired = new Set(stringsOf(newNode.required));
  for (const [name, oldProperty] of Object.entries(oldProperties)) {
    const path = `${at}.${name}`;
    if (!(name in newProperties)) {
      context.changes.push({
        kind: "schema-property-removed",
        at: path,
        summary: "the property was removed or renamed",
      });
      continue;
    }
    if (oldRequired.has(name) && !newRequired.has(name)) {
      context.changes.push({
        kind: "schema-property-made-optional",
        at: path,
        summary: "the property was always present and now may be absent",
      });
    } else if (!oldRequired.has(name) && newRequired.has(name)) {
      context.changes.push({
        kind: "schema-property-made-required",
        at: path,
        summary: "the property may be absent and is now always present",
      });
    }
    compareNode(oldProperty, newProperties[name], path, context);
  }
  for (const name of Object.keys(newProperties)) {
    if (name in oldProperties) continue;
    context.changes.push({
      kind: "schema-property-added",
      at: `${at}.${name}`,
      summary: "a property was added",
    });
  }
}

interface Variant {
  readonly key: string;
  readonly constants: readonly (readonly [string, unknown])[];
  readonly schema: unknown;
}

function compareUnions(
  oldVariants: readonly Variant[],
  newVariants: readonly Variant[],
  at: string,
  context: Context,
): void {
  if (!keysAreUnique(oldVariants) || !keysAreUnique(newVariants)) {
    if (!sameSchema(oldVariants, newVariants, context)) {
      manual(
        context,
        at,
        "a choice of shapes changed whose shapes cannot be told apart",
        undefined,
        undefined,
      );
    }
    return;
  }
  for (const oldVariant of oldVariants) {
    const match = newVariants.find((v) => v.key === oldVariant.key);
    const path = `${at}(${oldVariant.key})`;
    if (match === undefined) {
      context.changes.push({
        kind: "schema-variant-removed",
        at: path,
        summary: "one of the shapes the value could take was removed",
      });
      continue;
    }
    compareNode(oldVariant.schema, match.schema, path, context);
  }
  for (const newVariant of newVariants) {
    if (oldVariants.some((v) => v.key === newVariant.key)) continue;
    const path = `${at}(${newVariant.key})`;
    const origin = oldVariants.find((old) =>
      allowsConstants(old, newVariant, context),
    );
    if (origin === undefined) {
      context.changes.push({
        kind: "schema-variant-added",
        at: path,
        summary: "the value can take a shape it could not before",
      });
      continue;
    }
    context.changes.push({
      kind: "schema-variant-split-out",
      at: path,
      summary: "a shape was added for values another shape already allowed",
    });
    compareSplitOut(origin, newVariant, path, context);
  }
}

/**
 * A reader of the last release read the split-out values through the old
 * shape that allowed them, so apart from the properties that tell the
 * new shape apart, the new shape must still be compatible with it.
 */
function compareSplitOut(
  origin: Variant,
  newVariant: Variant,
  at: string,
  context: Context,
): void {
  const oldNode = resolve(origin.schema, context.oldRoot);
  const newNode = resolve(newVariant.schema, context.newRoot);
  if (!isNode(oldNode) || !isNode(newNode)) return;
  const names = new Set(newVariant.constants.map(([name]) => name));
  compareNode(
    withoutProperties(oldNode, names),
    withoutProperties(newNode, names),
    at,
    context,
  );
}

function withoutProperties(node: Node, names: ReadonlySet<string>): Node {
  return {
    ...node,
    properties: Object.fromEntries(
      Object.entries(recordOf(node.properties)).filter(
        ([name]) => !names.has(name),
      ),
    ),
    required: stringsOf(node.required).filter((name) => !names.has(name)),
  };
}

/**
 * Whether an old variant already accepted the values that tell a new
 * variant apart, as the engine's open event accepts any new event kind.
 */
function allowsConstants(
  oldVariant: Variant,
  newVariant: Variant,
  context: Context,
): boolean {
  if (newVariant.constants.length === 0) return false;
  const oldNode = resolve(oldVariant.schema, context.oldRoot);
  if (!isNode(oldNode)) return false;
  const properties = recordOf(oldNode.properties);
  return newVariant.constants.every(([name, value]) => {
    const property = resolve(properties[name], context.oldRoot);
    return isNode(property) && accepts(property, value);
  });
}

function accepts(node: Node, value: unknown): boolean {
  const values = valuesOf(node);
  if (values !== undefined) return values.some((v) => deepEqual(v, value));
  const types = typesOf(node);
  if (
    types !== undefined &&
    !types.includes(jsonType(value)) &&
    !(types.includes("number") && jsonType(value) === "integer")
  ) {
    return false;
  }
  if (typeof node.pattern === "string" && typeof value === "string") {
    try {
      return new RegExp(node.pattern, "u").test(value);
    } catch {
      return false;
    }
  }
  return true;
}

function jsonType(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number") {
    return Number.isInteger(value) ? "integer" : "number";
  }
  return typeof value;
}

function variantsOf(node: Node): Variant[] {
  const branches = (node.anyOf ?? node.oneOf) as unknown;
  const schemas = Array.isArray(branches) ? branches : [node];
  return schemas.map((schema) => {
    const constants = constantsOf(schema);
    return { key: variantKey(schema, constants), constants, schema };
  });
}

function constantsOf(schema: unknown): [string, unknown][] {
  if (!isNode(schema)) return [];
  return Object.entries(recordOf(schema.properties))
    .filter(([, property]) => isNode(property) && "const" in property)
    .map(([name, property]): [string, unknown] => [
      name,
      (property as Node).const,
    ])
    .sort(([a], [b]) => (a < b ? -1 : 1));
}

/**
 * A variant is known by the constant fields that tell it apart, such as
 * `ok=true`; failing those, by its type.
 */
function variantKey(
  schema: unknown,
  constants: readonly (readonly [string, unknown])[],
): string {
  if (!isNode(schema)) return JSON.stringify(schema);
  if (constants.length > 0) {
    return constants
      .map(([name, value]) => `${name}=${JSON.stringify(value)}`)
      .join(",");
  }
  const types = typesOf(schema);
  if (types !== undefined) return types.join("|");
  if ("$ref" in schema) return String(schema.$ref);
  return JSON.stringify(schema);
}

function keysAreUnique(variants: readonly Variant[]): boolean {
  return new Set(variants.map((v) => v.key)).size === variants.length;
}

function isUnion(node: Node): boolean {
  return Array.isArray(node.anyOf) || Array.isArray(node.oneOf);
}

function withoutUnion(node: Node): Node {
  const { anyOf: _anyOf, oneOf: _oneOf, ...rest } = node;
  return rest;
}

function hasConstraints(node: Node): boolean {
  return Object.keys(node).some(
    (keyword) => !ANNOTATIONS.has(keyword) && keyword !== "$defs",
  );
}

/** A pair of $refs is compared once, which also ends recursion. */
function alreadyCompared(
  oldSchema: unknown,
  newSchema: unknown,
  context: Context,
): boolean {
  const oldRef = refOf(oldSchema);
  const newRef = refOf(newSchema);
  if (oldRef === undefined || newRef === undefined) return false;
  const pair = `${oldRef}|${newRef}`;
  if (context.visited.has(pair)) return true;
  context.visited.add(pair);
  return false;
}

function refOf(schema: unknown): string | undefined {
  return isNode(schema) && typeof schema.$ref === "string"
    ? schema.$ref
    : undefined;
}

const DEFS_REF = /^#\/\$defs\/(.+)$/;

/** The node a schema stands for, following `#/$defs/...`; undefined for a $ref it cannot follow. */
function resolve(
  schema: unknown,
  root: JsonSchema,
): Node | boolean | undefined {
  let node = schema;
  for (let hops = 0; hops < 32; hops += 1) {
    const ref = refOf(node);
    if (ref === undefined) break;
    const name = DEFS_REF.exec(ref)?.[1];
    const defs = isNode(root) ? recordOf(root.$defs) : {};
    if (name === undefined || !(name in defs)) return undefined;
    node = defs[name];
  }
  if (typeof node === "boolean") return node;
  return isNode(node) ? node : undefined;
}

/**
 * Deep equality in which each `$ref` stands for what it points to, so a
 * change inside a definition is seen wherever the definition is used.
 */
function sameSchema(a: unknown, b: unknown, context: Context): boolean {
  return equalResolved(a, b, context, new Set());
}

function equalResolved(
  a: unknown,
  b: unknown,
  context: Context,
  seen: Set<string>,
): boolean {
  if (refOf(a) !== undefined || refOf(b) !== undefined) {
    return equalThroughRefs(a, b, context, seen);
  }
  if (
    typeof a !== "object" ||
    typeof b !== "object" ||
    a === null ||
    b === null
  ) {
    return a === b;
  }
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every((key) =>
    equalResolved(
      (a as Record<string, unknown>)[key],
      (b as Record<string, unknown>)[key],
      context,
      seen,
    ),
  );
}

function equalThroughRefs(
  a: unknown,
  b: unknown,
  context: Context,
  seen: Set<string>,
): boolean {
  const aRef = refOf(a);
  const bRef = refOf(b);
  const pair = `${aRef ?? ""}|${bRef ?? ""}`;
  if (aRef !== undefined && bRef !== undefined && seen.has(pair)) return true;
  seen.add(pair);
  const aNode = aRef === undefined ? a : resolve(a, context.oldRoot);
  const bNode = bRef === undefined ? b : resolve(b, context.newRoot);
  if (aNode === undefined || bNode === undefined) return deepEqual(a, b);
  return equalResolved(aNode, bNode, context, seen);
}

function typesOf(node: Node): string[] | undefined {
  if (typeof node.type === "string") return [node.type];
  if (Array.isArray(node.type)) return [...(node.type as string[])].sort();
  return undefined;
}

function valuesOf(node: Node): unknown[] | undefined {
  if (Array.isArray(node.enum)) return node.enum;
  if ("const" in node) return [node.const];
  return undefined;
}

/** `"any"` when the object accepts any further property. */
function extraProperties(node: Node): unknown {
  const extra = node.additionalProperties;
  if (extra === undefined || extra === true) return "any";
  if (isNode(extra) && Object.keys(extra).length === 0) return "any";
  return extra;
}

function manual(
  context: Context,
  at: string,
  summary: string,
  old: unknown,
  now: unknown,
): void {
  context.changes.push({
    kind: "schema-needs-manual-check",
    at,
    summary,
    ...(old === undefined ? {} : { old }),
    ...(now === undefined ? {} : { new: now }),
  });
}

function isNode(value: unknown): value is Node {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function recordOf(value: unknown): Record<string, unknown> {
  return isNode(value) ? (value as Record<string, unknown>) : {};
}

function stringsOf(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((v): v is string => typeof v === "string")
    : [];
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (
    typeof a !== "object" ||
    typeof b !== "object" ||
    a === null ||
    b === null
  ) {
    return false;
  }
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every((key) =>
    deepEqual(
      (a as Record<string, unknown>)[key],
      (b as Record<string, unknown>)[key],
    ),
  );
}
