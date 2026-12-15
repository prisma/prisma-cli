/**
 * Checks a value against a JSON Schema, for the keywords the engine's
 * generator emits: `type`, `properties`, `required`, `items`, `enum`,
 * `const`, `anyOf`/`oneOf`, `pattern`, `additionalProperties` and `$ref`
 * into `$defs`. Other keywords are not checked.
 */
import type { JsonSchema } from "./schema-compat";

type Node = { readonly [keyword: string]: unknown };

/** One line per problem, each starting with where it is: `$.commands[3].kind`. */
export function validateJson(value: unknown, schema: JsonSchema): string[] {
  const problems: string[] = [];
  check(value, schema, "$", schema, problems);
  return problems;
}

function check(
  value: unknown,
  schema: unknown,
  at: string,
  root: JsonSchema,
  problems: string[],
): void {
  const node = resolve(schema, root);
  if (node === false) {
    problems.push(`${at}: no value is allowed here`);
    return;
  }
  if (node === true || node === undefined) return;

  const variants = (node.anyOf ?? node.oneOf) as unknown;
  if (Array.isArray(variants)) {
    const matches = variants.some((variant) => {
      const inner: string[] = [];
      check(value, variant, at, root, inner);
      return inner.length === 0;
    });
    if (!matches) problems.push(`${at}: matches none of its allowed shapes`);
  }

  if (!matchesType(value, node.type)) {
    problems.push(`${at}: expected ${[node.type].flat().join(" or ")}`);
    return;
  }
  checkValue(value, node, at, problems);
  if (Array.isArray(value) && node.items !== undefined) {
    for (const [index, item] of value.entries()) {
      check(item, node.items, `${at}[${index}]`, root, problems);
    }
  }
  if (isNode(value)) checkObject(value, node, at, root, problems);
}

function checkValue(
  value: unknown,
  node: Node,
  at: string,
  problems: string[],
): void {
  if (Array.isArray(node.enum) && !node.enum.some((v) => equal(v, value))) {
    problems.push(
      `${at}: ${JSON.stringify(value)} is not one of ${JSON.stringify(node.enum)}`,
    );
  }
  if ("const" in node && !equal(node.const, value)) {
    problems.push(`${at}: expected ${JSON.stringify(node.const)}`);
  }
  if (
    typeof node.pattern === "string" &&
    typeof value === "string" &&
    !new RegExp(node.pattern, "u").test(value)
  ) {
    problems.push(`${at}: does not match ${node.pattern}`);
  }
}

function checkObject(
  value: Node,
  node: Node,
  at: string,
  root: JsonSchema,
  problems: string[],
): void {
  const properties = isNode(node.properties) ? node.properties : {};
  if (Array.isArray(node.required)) {
    for (const name of node.required) {
      if (typeof name === "string" && !(name in value)) {
        problems.push(`${at}.${name}: required, but absent`);
      }
    }
  }
  for (const [name, item] of Object.entries(value)) {
    const property = properties[name] ?? node.additionalProperties;
    if (property !== undefined) {
      check(item, property, `${at}.${name}`, root, problems);
    }
  }
}

function matchesType(value: unknown, type: unknown): boolean {
  if (type === undefined) return true;
  return [type].flat().some((t) => {
    switch (t) {
      case "object":
        return isNode(value);
      case "array":
        return Array.isArray(value);
      case "integer":
        return Number.isInteger(value);
      case "null":
        return value === null;
      default:
        return typeof value === t;
    }
  });
}

const DEFS_REF = /^#\/\$defs\/(.+)$/;

function resolve(
  schema: unknown,
  root: JsonSchema,
): Node | boolean | undefined {
  let node = schema;
  for (let hops = 0; hops < 32; hops += 1) {
    if (!isNode(node) || typeof node.$ref !== "string") break;
    const name = DEFS_REF.exec(node.$ref)?.[1];
    const defs = isNode(root) && isNode(root.$defs) ? root.$defs : {};
    if (name === undefined) return undefined;
    node = defs[name];
  }
  if (typeof node === "boolean") return node;
  return isNode(node) ? node : undefined;
}

function isNode(value: unknown): value is Node {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function equal(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
