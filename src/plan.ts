import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import { assembleReleasePlan } from "@changesets/assemble-release-plan";
import { readConfig } from "@changesets/config";
import { parseChangesetFile } from "@changesets/parse";
import { shouldSkipPackage } from "@changesets/should-skip-package";
import type { NewChangeset, Package } from "@changesets/types";
import { getPackages } from "@manypkg/get-packages";

import { configuration } from "./config";
import { lifecycle, PreFile, snapshotParameters, validSnapshot } from "./lifecycle";
import { parseSummary } from "./notes";
import { stagePlan } from "./stage";
import type { CheckOptions, Entry, FileChange, ReleasePackage } from "./types";

// Parse the same bytes we guard during versioning, with a path on every error.
async function readNotes(root: string, cwd: string, files?: Array<string>) {
  const dir = path.join(root, ".changeset");
  const archive = path.join(dir, "pre");
  const paths = new Set<string>();
  if (files?.length) {
    for (const name of files) {
      paths.add(path.resolve(cwd, name));
    }
  } else {
    for (const name of await readdir(dir)) {
      paths.add(path.join(dir, name));
    }
    try {
      for (const name of await readdir(archive)) {
        paths.add(path.join(archive, name));
      }
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
        throw error;
      }
    }
  }
  const changesets: Array<NewChangeset> = [];
  const sources = new Map<string, string>();
  for (const file of paths) {
    const base = path.basename(file);
    if (
      !base.endsWith(".md") ||
      base.startsWith(".") ||
      /^readme\.md$/i.test(base) ||
      ["AGENTS.md", "CLAUDE.md", "GEMINI.md"].includes(base)
    ) {
      continue;
    }
    if (![dir, archive].includes(path.dirname(file))) {
      throw new Error(`Expected a file in .changeset, got ${file}.`);
    }
    const relative = path.relative(root, file);
    const name = relative.split(path.sep).join("/");
    const contents = await readFile(file, "utf8");
    try {
      changesets.push({
        id: name.slice(".changeset/".length, -3),
        ...parseChangesetFile(contents),
      });
      sources.set(relative, contents);
    } catch (error) {
      throw new Error(`${name}:1: ${error instanceof Error ? error.message : String(error)}`, {
        cause: error,
      });
    }
  }
  return { changesets, sources };
}

export type Project = Awaited<ReturnType<typeof prepare>>;

export async function readProject({ cwd = process.cwd(), files, snapshot }: CheckOptions = {}) {
  const workspace = await getPackages(path.resolve(cwd));
  const root = workspace.rootDir;
  const byName = new Map<string, Package>(
    workspace.packages.map((pkg) => [pkg.packageJson.name, pkg]),
  );
  const [parsed, settings, pre] = await Promise.all([
    readConfig(root, workspace),
    configuration(root, [...byName.keys()]),
    lifecycle(root),
  ]);
  if (parsed.errors) {
    throw new AggregateError(parsed.errors, parsed.errors.join("\n"));
  }
  if (snapshot !== undefined && pre.state) {
    throw new Error("Finish the prerelease before creating a snapshot.");
  }
  const config = parsed.config;
  const { changesets, sources } = await readNotes(root, cwd, files);
  changesets.sort((a, b) => a.id.localeCompare(b.id, "en"));
  const ids = new Set(changesets.map((change) => change.id.toLowerCase()));
  const notes = new Map<string, Array<Entry>>();
  const problems: Array<string> = [];
  for (const change of changesets) {
    const file = `.changeset/${change.id}.md`;
    const archived = change.id.startsWith("pre/");
    if (archived && !pre.state) {
      throw new Error(`${file}: Unexpected prerelease changeset without pre.json.`);
    }
    if (ids.has("pre/" + change.id.toLowerCase())) {
      throw new Error(`${file}: Name already used by a prerelease changeset. Rename the new file.`);
    }
    // Changesets validates package targets before filtering out archived notes.
    let hasEligiblePackage = false;
    const skipped: Array<string> = [];
    for (const { name } of change.releases) {
      const pkg = byName.get(name);
      if (!pkg) {
        problems.push(`${file}:2: Unknown package "${name}".`);
      } else if (
        shouldSkipPackage(pkg, {
          ignore: config.ignore,
          allowPrivatePackages: config.privatePackages.version,
        })
      ) {
        skipped.push(name);
      } else {
        hasEligiblePackage = true;
      }
    }
    if (skipped.length && hasEligiblePackage) {
      problems.push(
        `${file}:2: Split this mixed changeset. Changesets will skip ${skipped.join(", ")}.`,
      );
    } else if (skipped.length && archived && pre.state?.mode === "exit") {
      // Graduation removes pre.json, which would orphan a skipped archived note.
      problems.push(`${file}:2: Include ${skipped.join(", ")} before finishing the prerelease.`);
    }
    if (archived && pre.state?.mode === "pre" && !files?.length) {
      sources.delete(path.normalize(file));
      continue;
    }
    const contents = sources.get(path.normalize(file));
    if (contents === undefined) {
      throw new Error(`Missing changeset source: ${file}`);
    }
    // An empty Changesets marker can include a reason without requesting a release.
    if (!change.releases.length) {
      continue;
    }
    if (change.releases.some((release) => release.type === "none")) {
      problems.push(`${file}:2: Set each package to patch, minor, or major.`);
    }
    try {
      notes.set(change.id, parseSummary(file, contents, change.summary, settings.categories));
    } catch (error) {
      problems.push(error instanceof Error ? error.message : String(error));
    }
  }
  if (problems.length) {
    throw new AggregateError(problems, problems.join("\n"));
  }
  const params =
    snapshot === undefined
      ? undefined
      : await snapshotParameters(root, snapshot, config.snapshot.prereleaseTemplate);
  const plan = assembleReleasePlan(changesets, workspace, config, pre.state, params);
  for (const release of plan.releases) {
    if (params && release.type !== "none" && !validSnapshot(release.newVersion)) {
      throw new Error(
        `Invalid snapshot version "${release.newVersion}". Check the Changesets snapshot template.`,
      );
    }
  }
  const guards: Array<FileChange> = [{ path: PreFile, before: pre.before, after: pre.before }];
  if (pre.before !== null) {
    sources.set(path.normalize(PreFile), pre.before);
  }
  if (params) {
    for (const [file, before] of sources) {
      guards.push({ path: file.split(path.sep).join("/"), before, after: before });
    }
  }
  return { root, workspace, byName, settings, plan, notes, sources, config, guards };
}

export async function prepare(options: CheckOptions = {}) {
  const { root, workspace, byName, settings, plan, notes, sources, config, guards } =
    await readProject(options);
  const { changes, updated, unchanged } = await stagePlan(
    workspace,
    plan,
    config,
    sources,
    options.snapshot,
  );
  guards.push(...unchanged.values());
  const releases: Array<ReleasePackage> = [];
  for (const release of plan.releases) {
    if (release.type === "none") {
      continue;
    }
    const pkg = byName.get(release.name);
    if (!pkg) {
      throw new Error(`Package "${release.name}" is missing from the workspace.`);
    }
    const manifest = pkg.packageJson;
    const next = updated.get(release.name);
    if (!next) {
      throw new Error(`Changesets did not update the manifest for ${release.name}.`);
    }
    const fields = ["dependencies", "optionalDependencies", "peerDependencies"] as const;
    const dependencies: Record<string, string> = {};
    for (const dep of plan.releases) {
      if (dep.type === "none") {
        continue;
      }
      // Shorthand workspace ranges are resolved at publish time, without a manifest edit.
      if (
        fields.some((field) => {
          const range = manifest[field]?.[dep.name];
          return range !== next[field]?.[dep.name] || /^workspace:[*^~]$/.test(range ?? "");
        })
      ) {
        dependencies[dep.name] = dep.newVersion;
      }
    }
    releases.push({
      name: release.name,
      type: release.type,
      oldVersion: manifest.version,
      version: release.newVersion,
      changesetIds: release.changesets,
      dependencies,
    });
  }
  releases.sort((a, b) => a.name.localeCompare(b.name, "en"));
  const manifest =
    workspace.rootPackage?.packageJson ??
    workspace.packages.find((pkg) => pkg.dir === root)?.packageJson;
  const repo = manifest && "repository" in manifest ? manifest.repository : undefined;
  const repository =
    typeof repo === "string"
      ? repo
      : repo && typeof repo === "object" && "url" in repo && typeof repo.url === "string"
        ? repo.url
        : undefined;
  return {
    root,
    changes,
    guards,
    snapshot: options.snapshot,
    channel: options.snapshot
      ? "snapshot"
      : plan.preState?.mode === "pre"
        ? plan.preState.tag
        : undefined,
    settings,
    byName,
    plan,
    notes,
    releases,
    repository,
    monorepo: workspace.tool.type !== "root",
    title: manifest?.name ?? path.basename(root),
  };
}
