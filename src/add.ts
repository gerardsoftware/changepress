import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { lstat, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";

import { readConfig } from "@changesets/config";
import { shouldSkipPackage } from "@changesets/should-skip-package";
import type { Config, Package } from "@changesets/types";
import { defineCommand } from "@crustjs/core";
import { getPackages } from "@manypkg/get-packages";

import { configuration, packageMatcher } from "./config";
import { categoryLabel, parseNotes } from "./notes";

const Bumps = ["patch", "minor", "major"] as const;
const Body = "## {{category}}\n\n### {{title}}\n\n{{summary}}\n\n{{details}}";
export interface AddOptions {
  cwd?: string;
  /** Workspace names, optionally followed by a colon and a package-specific bump. */
  packages?: ReadonlyArray<string>;
  bump?: (typeof Bumps)[number];
  since?: string;
  template?: string;
  category?: string;
  title?: string;
  summary?: string;
  details?: string;
}

// Compare the working tree to the fork point without fetching a missing base in a shallow clone.
async function changedPackages(
  root: string,
  packages: Array<Package>,
  config: Config,
  since?: string,
) {
  const git = async (...args: Array<string>) =>
    (
      await promisify(execFile)("git", args, {
        cwd: root,
        env: { ...process.env, GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "" },
      })
    ).stdout;
  const base = since ?? config.baseBranch;
  if (!base || base.startsWith("-")) {
    throw new Error("Expected a Git reference.");
  }
  const ancestor = await git("merge-base", "HEAD", base).catch(() => "");
  if (since && !ancestor) {
    throw new Error(`Cannot find a common Git ancestor with "${base}".`);
  }
  const ref =
    ancestor.trim() || (await git("rev-parse", "--verify", "HEAD").catch(() => "")).trim();
  const diff = ref
    ? await git(
        "diff",
        "--relative",
        "--name-only",
        "-z",
        "--no-renames",
        "--no-ext-diff",
        ref,
        "--",
        ".",
      )
    : "";
  const files = await git(
    "ls-files",
    "-z",
    "--exclude-standard",
    "--others",
    ...(ref ? [] : ["--cached"]),
    "--",
    ".",
  );
  const ordered = packages.toSorted((a, b) => b.dir.length - a.dir.length);
  const matches = packageMatcher(config.changedFilePatterns);
  const names = new Set<string>();
  for (const file of (diff + files).split("\0")) {
    if (!file) {
      continue;
    }
    const absolute = path.resolve(root, file);
    const owner = ordered.find((pkg) => absolute.startsWith(pkg.dir + path.sep));
    if (owner && matches(path.relative(owner.dir, absolute).split(path.sep).join("/"))) {
      names.add(owner.packageJson.name);
    }
  }
  return names;
}

type Ask = (prompt: string, fallback?: string) => Promise<string>;
async function choose(
  ask: Ask | undefined,
  label: string,
  choices: ReadonlyArray<string>,
  fallback: string,
) {
  if (!ask) {
    return fallback;
  }
  const menu = choices.map((name, i) => `${i + 1}. ${name}`).join(", ");
  for (;;) {
    const reply = await ask(`${label} (${menu})`, fallback);
    const choice = choices.find((name, i) => name === reply || String(i + 1) === reply);
    if (choice) {
      return choice;
    }
  }
}

async function createNote(options: AddOptions, ask?: Ask) {
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const workspace = await getPackages(cwd);
  const { rootDir: root, packages } = workspace;
  const directory = path.join(root, ".changeset");
  if (!(await lstat(directory).catch(() => undefined))?.isDirectory()) {
    throw new Error("Run changepress init to create a local .changeset directory.");
  }
  const parsed = await readConfig(root, workspace);
  if (parsed.errors) {
    throw new Error(parsed.errors.join("\n"));
  }
  const { config } = parsed;
  const { categories } = await configuration(
    root,
    packages.map((pkg) => pkg.packageJson.name),
  );
  const available = packages
    .filter(
      (pkg) =>
        !shouldSkipPackage(pkg, {
          ignore: config.ignore,
          allowPrivatePackages: config.privatePackages.version,
        }),
    )
    .map((pkg) => pkg.packageJson.name)
    .sort();
  if (!available.length) {
    throw new Error("No workspace packages are eligible for release.");
  }
  let selected = options.packages;
  if (selected?.length && options.since !== undefined) {
    throw new Error("Use --package or --since separately.");
  }
  if (!selected?.length) {
    if (packages.length === 1 && options.since === undefined) {
      selected = available;
    } else {
      const changed = await changedPackages(root, packages, config, options.since).catch(
        (error: unknown) => {
          if (options.since !== undefined) {
            throw error;
          }
          return new Set<string>();
        },
      );
      selected = available.filter((name) => changed.has(name));
      if (ask) {
        const reply = await ask(
          `Packages (${available.join(", ")})\nEnter comma-separated names`,
          selected.join(", "),
        );
        selected = reply
          .split(",")
          .map((name) => name.trim())
          .filter(Boolean);
      }
    }
  }
  if (!selected.length) {
    throw new Error("No changed packages detected. Use --package to choose one.");
  }
  const releases = new Map<string, string>();
  for (const spec of selected) {
    const [name, explicit, ...rest] = spec.split(":");
    if (!name || !available.includes(name)) {
      throw new Error(`Unknown or skipped package "${name}".`);
    }
    if (releases.has(name)) {
      throw new Error(`Duplicate package "${name}".`);
    }
    const bump =
      explicit ?? options.bump ?? (await choose(ask, `Bump for ${name}`, Bumps, "patch"));
    if (rest.length || !Bumps.some((value) => value === bump)) {
      throw new Error(`Choose patch, minor or major for ${name}.`);
    }
    releases.set(name, bump);
  }

  const template =
    options.template === undefined
      ? Body
      : await readFile(path.resolve(cwd, options.template), "utf8");
  const fields = ["category", "title", "summary", "details"] as const;
  const values = new Map<string, string>();
  for (const field of fields) {
    let value = options[field]?.trim();
    if (!template.includes("{{" + field + "}}")) {
      if (value) {
        throw new Error(`The template has no {{${field}}} placeholder for --${field}.`);
      }
      continue;
    }
    if (field === "category") {
      const fallback = categories.includes("Improvements") ? "Improvements" : categories[0];
      value ??= await choose(ask, "Category", categories, fallback);
      if (!categories.includes(value)) {
        throw new Error(`Choose a category from ${categories.join(", ")}.`);
      }
      value = categoryLabel(value);
    } else if (field === "details") {
      value ??= "";
    } else {
      value ??= await ask?.(field === "title" ? "Title" : "Summary");
      if (!value) {
        throw new Error(`Provide --${field} for this changeset.`);
      }
      if (field === "title" && /[\r\n]/.test(value)) {
        throw new Error("Use a single line for the title.");
      }
    }
    values.set(field, value);
  }
  const body = template
    .replaceAll(
      /{{(category|title|summary|details)}}/g,
      (token, field: string) => values.get(field) ?? token,
    )
    .trim();
  const frontmatter = [...releases]
    .map(([name, bump]) => `${JSON.stringify(name)}: ${bump}`)
    .join("\n");
  const contents = `---\n${frontmatter}\n---\n\n${body}\n`;
  const slug =
    values
      .get("title")
      ?.toLowerCase()
      .slice(0, 48)
      .replaceAll(/[^a-z0-9]+/g, "-")
      .replaceAll(/^-|-$/g, "") || "change";
  const file = `.changeset/${slug}-${randomBytes(5).toString("hex")}.md`;
  parseNotes(file, contents, categories);
  await writeFile(path.join(root, file), contents, { flag: "wx" });
  return file;
}

/** Write one validated Markdown changeset and return its workspace-relative path. */
export function add(options: AddOptions): Promise<string> {
  return createNote(options);
}

export const Add = defineCommand("add", { description: "Write a Markdown changeset" }, (cmd) =>
  cmd
    .flags(
      { name: "cwd", type: "string", description: "Run in the specified project directory" },
      {
        name: "package",
        type: "string",
        multiple: true,
        description: "Select a package by name or name:bump (repeatable)",
      },
      {
        name: "bump",
        type: "string",
        choices: Bumps,
        description: "Default version bump (patch by default)",
      },
      {
        name: "since",
        type: "string",
        description: "Detect changed packages from the merge base with a Git ref",
      },
      { name: "category", type: "string", description: "Choose a configured category" },
      { name: "title", type: "string", description: "Heading for the change" },
      { name: "summary", type: "string", description: "Describe the change in one paragraph" },
      { name: "details", type: "string", description: "Additional Markdown below the summary" },
      { name: "template", type: "string", description: "Path to a Markdown body template" },
      { name: "interactive", type: "boolean", description: "Prompt for missing values" },
    )
    .action(async ({ flags, stdout, rawArgs }) => {
      if (rawArgs.length) {
        throw new Error("Select packages with --package.");
      }
      const { package: packages, interactive, ...options } = flags;
      const prompt =
        interactive ??
        (process.stdin.isTTY && !options.title && !options.summary && !options.template);
      if (!prompt) {
        stdout(await add({ ...options, packages }));
        return;
      }
      const input = createInterface({ input: process.stdin, output: process.stderr });
      const answers = input[Symbol.asyncIterator]();
      try {
        const file = await createNote({ ...options, packages }, async (label, fallback) => {
          process.stderr.write(`${label}${fallback ? ` [${fallback}]` : ""} > `);
          const reply = await answers.next();
          if (reply.done) {
            throw new Error("Changeset creation cancelled.");
          }
          return reply.value.trim() || fallback || "";
        });
        stdout(file);
      } finally {
        input.close();
      }
    }),
);
