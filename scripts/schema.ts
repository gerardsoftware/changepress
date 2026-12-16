import { execSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";

import { Schema } from "effect";
import { ConfigSchema } from "../src/config";

// Effect represents optional JS undefined as JSON null. In a config file
// optional properties must instead be omitted. Functions require a TS/JS config.
function jsonOnly(value: Schema.MutableJson): Schema.MutableJson {
  if (Array.isArray(value)) {
    return value.map(jsonOnly);
  }
  if (value === null || typeof value !== "object") {
    return value;
  }
  const node = Object.fromEntries(Object.entries(value).map(([key, v]) => [key, jsonOnly(v)]));
  if (node.additionalProperties === true) {
    node.additionalProperties = false;
  }
  if (Array.isArray(node.anyOf)) {
    const choices = node.anyOf.filter(
      (variant) =>
        !(variant && typeof variant === "object" && "type" in variant && variant.type === "null"),
    );
    if (choices.length === 1 && choices[0] !== undefined) {
      return choices[0];
    }
    node.anyOf = choices;
  }
  if (Array.isArray(node.enum) && node.enum.includes("changelog")) {
    node.enum = node.enum.filter((item) => item !== "custom");
  }
  if (node.properties && typeof node.properties === "object" && "render" in node.properties) {
    delete node.properties.render;
  }
  return node;
}

const { schema, definitions } = Schema.toJsonSchemaDocument(ConfigSchema);
const config = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  title: "Changepress configuration",
  ...schema,
  ...(Object.keys(definitions).length ? { $defs: definitions } : null),
  not: { required: ["preset", "outputs"] },
};
const generated = jsonOnly(Schema.decodeUnknownSync(Schema.MutableJson)(config));
const file = "config.schema.json";
if (process.argv.includes("--check")) {
  if (!isDeepStrictEqual(JSON.parse(await readFile(file, "utf8")), generated)) {
    throw new Error(`${file} is out of date. Run pnpm schema.`);
  }
} else {
  await writeFile(file, JSON.stringify(generated, null, 2) + "\n");
  execSync(`vp fmt ${file}`, { stdio: "inherit" });
}
