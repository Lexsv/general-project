import { isActiveProvider } from "../shared/active-providers.ts";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { isDeepStrictEqual } from "node:util";
import { executionError } from "../shared/execution-policy.ts";

import { supportedPattern } from "./schema-pattern.mjs";

const scalar = { type: ["string", "number", "boolean", "null"] };
const count = { type: "integer", minimum: 0 };
const child = { $ref: "#" };
const draft2020 = "https://json-schema.org/draft/2020-12/schema";
const dialects = new Set([
  "http://json-schema.org/draft-07/schema#",
  draft2020,
]);
// Positive list for our three function-declaration transports. Only dialect-neutral
// constraints with identical local validation semantics are admitted. Unknown
// keywords (including remote refs and custom formats) fail closed.
const profile = {
  type: "object",
  additionalProperties: false,
  properties: {
    type: {
      enum: [
        "object",
        "array",
        "string",
        "number",
        "integer",
        "boolean",
        "null",
      ],
    },
    title: { type: "string" },
    description: { type: "string" },
    default: {},
    examples: { type: "array" },
    // Common nullable field form emitted by Pydantic catalogs.
    anyOf: {type:"array",minItems:2,maxItems:2,items:child,contains:{type:"object",required:["type"],properties:{type:{const:"null"}},additionalProperties:false}},
    properties: { type: "object", additionalProperties: child },
    required: { type: "array", uniqueItems: true, items: { type: "string" } },
    additionalProperties: { anyOf: [{ type: "boolean" }, child] },
    items: child,
    enum: { type: "array", minItems: 1, uniqueItems: true, items: scalar },
    const: scalar,
    minimum: { type: "number" },
    maximum: { type: "number" },
    exclusiveMinimum: { type: "number" },
    exclusiveMaximum: { type: "number" },
    multipleOf: { type: "number", exclusiveMinimum: 0 },
    format: { const: "date-time" },
    pattern: { type: "string", maxLength: 2048 },
    minLength: count,
    maxLength: count,
    minItems: count,
    maxItems: count,
    minProperties: count,
    maxProperties: count,
    uniqueItems: { type: "boolean" },
  },
};
// Outputs stay local. They need no model-facing function declaration, but still
// use a positive list so references and unbounded patterns cannot reach AJV.
const outputProfile = {
  ...profile,
  properties: {
    ...profile.properties,
    anyOf: { type: "array", minItems: 1, maxItems: 8, items: child },
    propertyNames: child,
    patternProperties: { type: "object", additionalProperties: child },
    "x-fastmcp-wrap-result": { type: "boolean" },
    "x-fastmcp-top-level-schema": { type: "string" },
  },
};
const profileCompiler = new AjvJsonSchemaValidator();
const checkInputProfile = profileCompiler.getValidator(profile);
const checkOutputProfile = profileCompiler.getValidator(outputProfile);

// Validate JSON trees before compiling untrusted catalogs or validating values.
// The SDK's AJV uses JavaScript property lookup. Reject reserved object keys and
// use null-prototype objects so inherited properties cannot satisfy a required key.
const pointer = (path, key) => path + "/" + String(key).replaceAll("~", "~0").replaceAll("/", "~1");
function incompatible(path, rule) {
  const error = new Error(rule);
  error.schemaPath = path;
  throw error;
}
function jsonTree(value, depth = 0, budget = { remaining: 12000 }, path = "") {
  if (depth > 48 || --budget.remaining < 0) incompatible(path, "JSON depth or node limit exceeded.");
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "string" ||
    (typeof value === "number" && Number.isFinite(value))
  )
    return value;
  if (Array.isArray(value))
    return Array.from(value, (item, i) => jsonTree(item, depth + 1, budget, pointer(path, i)));
  if (
    !value ||
    typeof value !== "object" ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))
  )
    incompatible(path, "Expected a JSON value.");
  const out = Object.create(null);
  for (const [key, item] of Object.entries(value)) {
    if (Object.hasOwn(Object.prototype, key) || key === "prototype")
      incompatible(pointer(path, key), "Reserved object key.");
    out[key] = jsonTree(item, depth + 1, budget, pointer(path, key));
  }
  return out;
}

function schemaChildren(schema, path) {
  const children = [];
  for (const key of ["properties", "patternProperties", "anyOf"]) {
    const value = schema[key];
    if (value && typeof value === "object") {
      const at = pointer(path, key);
      for (const [name, child] of Object.entries(value))
        children.push([child, pointer(at, name)]);
    }
  }
  for (const key of ["items", "additionalProperties", "propertyNames"]) {
    if (Object.hasOwn(schema, key)) children.push([schema[key], pointer(path, key)]);
  }
  return children;
}

// Ask the selected profile about individual keywords only on the rejection path.
function explainProfile(schema, selected, checkProfile, path = "") {
  for (const [key, value] of Object.entries(schema)) {
    const at = pointer(path, key);
    if (!Object.hasOwn(selected.properties, key)) incompatible(at, "Keyword is outside the supported profile.");
    const check = checkProfile({ [key]: value });
    if (check.valid) continue;
    if (selected === profile && key === "anyOf" && Array.isArray(value)) {
      if (value.length !== 2 || !value.some(v => v?.type === "null" && Object.keys(v).length === 1))
        incompatible(at, "Expected exactly two alternatives including a null-only branch.");
    }
    for (const [child, childPath] of schemaChildren({ [key]: value }, path)) {
      if (!child || typeof child !== "object" || Array.isArray(child))
        incompatible(childPath, key === "additionalProperties" ? "Expected a boolean or schema object." : "Expected a schema object.");
      if (!checkProfile(child).valid) explainProfile(child, selected, checkProfile, childPath);
    }
    const rule = selected.properties[key];
    if (rule.const !== undefined) incompatible(at, `Only ${JSON.stringify(rule.const)} is supported.`);
    if (key === "type") incompatible(at, "Expected a single JSON Schema primitive type name.");
    incompatible(at, check.errorMessage?.replace(/^data[^ ]* /, "") ?? "Invalid keyword value.");
  }
  incompatible(path, "Expected a schema object.");
}

function visitSchemas(schema, visit, path = "") {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) return;
  visit(schema, path);
  for (const [child, childPath] of schemaChildren(schema, path)) visitSchemas(child, visit, childPath);
}

function checkPatterns(schema, path) {
  const message = "Pattern is outside the bounded regular expression profile.";
  if (Object.hasOwn(schema, "pattern") && !supportedPattern(schema.pattern))
    incompatible(pointer(path, "pattern"), message);
  const at = pointer(path, "patternProperties");
  for (const key of Object.keys(schema.patternProperties ?? {})) {
    // A short literal suffix requires no backtracking or unbounded repetitions.
    if (!supportedPattern(key) && !/^[a-zA-Z0-9_-]{1,64}\$$/.test(key))
      incompatible(pointer(at, key), message);
  }
}

// The SDK compiles with draft-07 AJV. The admitted assertions agree across the
// dialects after lowering uniform, fixed-length 2020-12 tuples to items.
function normalizeFixedTuple(schema) {
  const prefix = schema.prefixItems;
  if (schema.type !== "array" || !Array.isArray(prefix) || !prefix.length ||
      schema.minItems !== prefix.length || schema.maxItems !== prefix.length ||
      Object.hasOwn(schema, "items") ||
      !prefix.every(item => isDeepStrictEqual(item, prefix[0]))) return false;
  schema.items = prefix[0];
  delete schema.prefixItems;
  return true;
}

// Each compiled catalog is scoped to the run. No global cache of untrusted schemas.
export function createProviderInputValidator(provider) {
  const prepare = createSchemaValidator();
  return (schema, now, options) => prepare(schema, now, provider, options);
}

export function createMcpOutputValidator() {
  const prepare = createSchemaValidator(true);
  return (schema, now) => prepare(schema, now);
}

function createSchemaValidator(output = false) {
  const compiler = new AjvJsonSchemaValidator();
  const selected = output ? outputProfile : profile;
  const checkProfile = output ? checkOutputProfile : checkInputProfile;
  return function prepareSchema(schema, now, provider, { normalizeNullableInput = false } = {}) {
    let diagnostic = "Unsupported provider or root schema.";
    try {
      if (!output && !isActiveProvider(provider)) incompatible("", "Unsupported provider profile.");
      if (schema?.type !== "object") incompatible("/type", "The root schema must declare type object.");
      diagnostic = "Schema exceeds the admitted JSON structure or dialect.";
      const json = jsonTree(schema);
      const dialect = Object.hasOwn(json, "$schema") ? json.$schema : draft2020;
      if (!dialects.has(dialect)) incompatible("/$schema", "Unsupported JSON Schema dialect.");
      delete json.$schema;
      const nullableNodes = [];
      let normalizedTuple = false;
      if (output || normalizeNullableInput) {
        visitSchemas(json, (node, path) => {
          if (dialect === draft2020 && normalizeFixedTuple(node)) normalizedTuple = true;
          if (!normalizeNullableInput || node.nullable !== true) return;
          if (!path) incompatible("/nullable", "Tool arguments must be a non-null object.");
          if (!profile.properties.type.enum.includes(node.type))
            incompatible(pointer(path, "nullable"), "Nullable requires an explicit supported type.");
          delete node.nullable;
          nullableNodes.push(node);
        });
      }
      diagnostic = "Schema keyword or keyword value is outside the supported profile.";
      if (!checkProfile(json).valid) explainProfile(json, selected, checkProfile);
      diagnostic = "Pattern is outside the bounded regular expression profile.";
      visitSchemas(json, checkPatterns);
      for (const node of nullableNodes) {
        if (node.type === "null") continue;
        const typed = { type: node.type };
        // An admitted existing anyOf already accepts null. Retain its narrowing
        // on the typed branch. Sibling constraints such as enum still apply to both.
        if (node.anyOf) typed.anyOf = node.anyOf;
        delete node.type;
        node.anyOf = [typed, { type: "null" }];
      }
      diagnostic = "Schema could not be compiled.";
      const validate = compiler.getValidator(json);
      let declaration = schema;
      if (!output && (normalizedTuple || nullableNodes.length))
        declaration = Object.hasOwn(schema, "$schema") ? { ...json, $schema: schema.$schema } : json;
      return {
        ok: true,
        schema: declaration,
        data: (value) => {
          try {
            return validate(jsonTree(value)).valid;
          } catch {
            return false;
          }
        },
      };
    } catch (failure) {
      const schemaPath = failure.schemaPath ?? "";
      return {
        ok: false,
        error: {...executionError(
          "unsupported_schema",
          "provider-adapter",
          "compatibility",
          now,
        ), schemaPath, diagnostic: failure.schemaPath !== undefined ? failure.message : diagnostic},
      };
    }
  };
}
