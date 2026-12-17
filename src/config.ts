import path from "node:path";

import { loadConfig } from "c12";
import { Schema } from "effect";
import picomatch from "picomatch";

import { readOutput } from "./apply";
import { validateCompare } from "./compare";
import { validateTemplate } from "./template";
import type { Release, RendererContext } from "./types";

export const Categories = [
  "Breaking Changes",
  "New Features",
  "Improvements",
  "Bug Fixes",
  "Performance",
  "Security",
  "Documentation",
] as const;

const Name = Schema.String.check(Schema.isPattern(/^[^\r\n]*\S[^\r\n]*$/u));
const Strategy = Schema.Union([
  Schema.Struct({ strategy: Schema.Literal("date") }),
  Schema.Struct({ strategy: Schema.Literal("package"), package: Name }),
  Schema.Struct({ strategy: Schema.Literal("custom"), id: Name }),
]);
export interface Group {
  title: string;
  members: Set<string>;
  release?: typeof Strategy.Type;
}
const GroupSchema = Schema.Struct({
  release: Schema.optional(Strategy),
  title: Schema.optional(Name),
  packages: Schema.NonEmptyArray(Name),
});

export type Renderer = (release: Release, context: RendererContext) => string | Promise<string>;
const OutputSchema = Schema.Struct({
  type: Schema.Literals(["changelog", "markdown", "mdx", "github", "json", "custom"]),
  path: Schema.optional(Name),
  scope: Schema.optional(Schema.Literals(["package", "workspace", "group"])),
  group: Schema.optional(Name),
  packages: Schema.optional(Schema.NonEmptyArray(Name)),
  categories: Schema.optional(Schema.NonEmptyArray(Name)),
  groupBy: Schema.optional(Schema.Literal("product")),
  compare: Schema.optional(Schema.Union([Schema.Boolean, Name])),
  template: Schema.optional(Schema.String),
  frontmatter: Schema.optional(
    Schema.Union([
      Schema.Boolean,
      Schema.Record(Name, Schema.Union([Schema.String, Schema.Boolean, Schema.Finite])),
    ]),
  ),
  detail: Schema.optional(Schema.Literals(["compact", "standard", "full"])),
  attribution: Schema.optional(
    Schema.Literals(["collective", "inline", "github", "minimal", false]),
  ),
  firstTimeContributors: Schema.optional(Schema.Boolean),
  render: Schema.optional(
    Schema.declare<Renderer>((value): value is Renderer => typeof value === "function"),
  ),
});

export const ConfigSchema = Schema.Struct({
  preset: Schema.optional(Schema.Literals(["packages", "github", "docs"])),
  $schema: Schema.optional(Name),
  history: Schema.optional(
    Schema.Union([
      Schema.Boolean,
      Schema.Struct({
        path: Schema.optional(Name),
        attribution: Schema.optional(Schema.Literal(false)),
      }),
    ]),
  ),
  categories: Schema.optional(Schema.NonEmptyArray(Name)),
  groups: Schema.optional(Schema.Record(Name, GroupSchema)),
  attribution: Schema.optional(
    Schema.Union([
      Schema.Literal(false),
      Schema.Struct({
        provider: Schema.optional(Schema.Literals(["auto", "github", "git", "manual"])),
        repository: Schema.optional(Name),
        maintainers: Schema.optional(Schema.Array(Name)),
        includeMaintainers: Schema.optional(Schema.Boolean),
        excludeBots: Schema.optional(Schema.Boolean),
        coauthors: Schema.optional(Schema.Boolean),
        cache: Schema.optional(Schema.Boolean),
        firstTimeContributors: Schema.optional(Schema.Boolean),
        required: Schema.optional(Schema.Boolean),
        exclude: Schema.optional(Schema.Array(Name)),
      }),
    ]),
  ),
  outputs: Schema.optional(Schema.NonEmptyArray(OutputSchema)),
});

export type Config = typeof ConfigSchema.Type;
export type OutputConfig = typeof OutputSchema.Type;
export const Presets = {
  packages: [{ type: "changelog" }],
  github: [{ type: "changelog" }, { type: "github", path: "release.md", attribution: "github" }],
  docs: [
    { type: "changelog" },
    { type: "markdown", template: "docs", path: "docs/releases/{id}.md" },
  ],
} as const satisfies Record<string, ReadonlyArray<OutputConfig>>;

export function defineConfig(config: Config): Config {
  return config;
}

export function packageMatcher(patterns: ReadonlyArray<string>) {
  const includes: Array<string> = [];
  const excludes: Array<string> = [];
  for (const pattern of patterns) {
    if (pattern.startsWith("!") && !pattern.startsWith("!(")) {
      excludes.push(pattern.slice(1));
    } else {
      includes.push(pattern);
    }
  }
  const include = includes.length ? picomatch(includes) : () => true;
  const exclude = excludes.length ? picomatch(excludes) : () => false;
  return (name: string) => include(name) && !exclude(name);
}

export function outputPath(root: string, expanded: string, template = expanded) {
  const relative = path.relative(root, path.resolve(root, expanded));
  if (
    path.isAbsolute(expanded) ||
    path.isAbsolute(relative) ||
    !relative ||
    /[{}]/.test(expanded) ||
    relative
      .split(path.sep)
      .some((part) =>
        ["..", ".git", ".changeset", "node_modules", ".changepress-release"].includes(
          part.toLowerCase(),
        ),
      ) ||
    /^(package(-lock)?|tsconfig|changepress.config)\.json$/i.test(path.basename(relative))
  ) {
    throw new Error(`Invalid output path "${template}". Use a release file inside the workspace.`);
  }
  return relative.split(path.sep).join("/");
}

export const ChangesetConfigPath = ".changeset/changepress.json";

export async function readConfig(root: string) {
  const loaded = await loadConfig({
    name: "changepress",
    cwd: root,
    dotenv: false,
    rcFile: false,
    extend: false,
    packageJson: false,
  });
  const fallback = loaded._configFile ? null : await readOutput(root, ChangesetConfigPath);
  const input: unknown = fallback === null ? (loaded.config ?? {}) : JSON.parse(fallback);
  const config = Schema.decodeUnknownSync(ConfigSchema)(input, {
    onExcessProperty: "error",
  });
  if (!config.history) {
    return { ...config, history: undefined };
  }
  const history = config.history === true ? {} : config.history;
  const file = outputPath(root, history.path ?? "releases.json");
  if (!file.endsWith(".json")) {
    throw new Error("Use a fixed .json path for release history.");
  }
  return { ...config, history: { ...history, path: file } };
}

export async function configuration(root: string, packageNames: Array<string>) {
  const config = await readConfig(root);
  const categories = config.categories ?? Categories;
  if (new Set(categories).size !== categories.length) {
    throw new Error("Category names must be unique.");
  }
  const groups = new Map<string, Group>();
  for (const [id, group] of Object.entries(config.groups ?? {})) {
    if (!/^[\w-]+$/.test(id)) {
      throw new Error(`Invalid group name "${id}".`);
    }
    const matches = packageMatcher(group.packages);
    const members = new Set(packageNames.filter((name) => matches(name)));
    if (!members.size) {
      throw new Error(`Group "${id}" matches no workspace packages.`);
    }
    const { release } = group;
    if (release?.strategy === "package" && !members.has(release.package)) {
      throw new Error(`Lead package "${release.package}" must belong to group "${id}".`);
    }
    if (
      release?.strategy === "custom" &&
      (!/^[\p{L}\p{N}][\p{L}\p{N} ._+-]*$/u.test(release.id) || /[ .]$/.test(release.id))
    ) {
      throw new Error(`Invalid custom release ID "${release.id}" for group "${id}".`);
    }
    groups.set(id, { title: group.title ?? id, members, release });
  }
  if (config.outputs && config.preset) {
    throw new Error(
      "Use a preset or explicit outputs. Spread presets into outputs to customize them.",
    );
  }
  const outputs: ReadonlyArray<OutputConfig> =
    config.outputs ?? Presets[config.preset ?? "packages"];
  for (const output of outputs) {
    if (output.group && !groups.has(output.group)) {
      throw new Error(`Unknown group "${output.group}".`);
    }
    if (output.group && output.scope && output.scope !== "group") {
      throw new Error("Use group with group scope only.");
    }
    if (output.scope === "group" && !groups.size) {
      throw new Error("Configure groups before using group outputs.");
    }
    if (output.packages) {
      const matches = packageMatcher(output.packages);
      if (!packageNames.some((name) => matches(name))) {
        throw new Error("Output package filter matches no workspace packages.");
      }
    }
    for (const category of output.categories ?? []) {
      if (![...categories, "Dependencies", "Maintenance"].includes(category)) {
        throw new Error(`Unknown output category "${category}".`);
      }
    }
    if (
      output.groupBy &&
      (output.group ||
        (output.scope ?? (output.type === "changelog" ? "package" : "workspace")) !== "workspace" ||
        output.type === "json" ||
        output.type === "custom" ||
        !groups.size)
    ) {
      throw new Error(
        "Grouping by product requires configured groups and a workspace Markdown, MDX, GitHub or changelog output.",
      );
    }
    if (output.compare !== undefined) {
      if (output.type !== "github") {
        throw new Error("Use compare with GitHub outputs only.");
      }
      validateCompare(output.compare);
    }
    validateTemplate(output);
    if (output.render && output.type !== "custom") {
      throw new Error("Use render with custom outputs only.");
    }
    if (output.type === "custom" && (!output.render || !output.path)) {
      throw new Error("Custom outputs require path and render.");
    }
  }
  return {
    categories,
    groups,
    outputs,
    attribution: config.attribution ?? {},
    history: config.history,
  };
}
