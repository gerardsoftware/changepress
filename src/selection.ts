import { createHash } from "node:crypto";

import { packageMatcher } from "./config";
import type { OutputConfig } from "./config";
import type { Project } from "./plan";
import type {
  HistoricalGroup,
  PreviewOptions,
  Release,
  ReleaseEntry,
  ReleasePackage,
} from "./types";

interface Target {
  title: string;
  packages: Array<ReleasePackage>;
  group?: string;
  pkg?: ReleasePackage;
}

function groupTargets({ settings, releases }: Project, group?: string) {
  return [...settings.groups].flatMap(([id, { title, members }]) => {
    if (group && group !== id) {
      return [];
    }
    const packages = releases.filter((pkg) => members.has(pkg.name));
    return packages.length ? [{ title, packages, group: id }] : [];
  });
}

function targets(project: Project, output: OutputConfig, options: PreviewOptions): Array<Target> {
  const { settings, releases, byName } = project;
  const selected = options.package;
  if (selected && !byName.has(selected)) {
    throw new Error(`Unknown package "${selected}".`);
  }
  const group = options.group ?? output.group;
  if (group && !settings.groups.has(group)) {
    throw new Error(`Unknown group "${group}".`);
  }
  if (group || output.scope === "group") {
    return groupTargets(project, group);
  }
  if (
    !selected &&
    (output.scope ?? (output.type === "changelog" ? "package" : "workspace")) === "workspace"
  ) {
    return releases.length ? [{ title: project.title, packages: releases }] : [];
  }
  return releases
    .filter((pkg) => !selected || pkg.name === selected)
    .map((pkg) => ({ title: pkg.name, pkg, packages: [pkg] }));
}

// Compute identity before filtering. A highlights page and the full announcement
// for a product must refer to the same release, even if one omits the lead package.
function identity(project: Project, target: Target, date: string) {
  const versions = target.packages.map((pkg) => [pkg.name, pkg.version]);
  const digest = createHash("sha256").update(JSON.stringify(versions)).digest("hex").slice(0, 8);
  const id = `${date}-${digest}`;
  const strategy = target.group ? project.settings.groups.get(target.group)?.release : undefined;
  let version = id;
  if (target.pkg) {
    version = target.pkg.version;
  }
  if (strategy?.strategy === "date") {
    version = date;
  }
  if (strategy?.strategy === "custom") {
    version = strategy.id;
  }
  if (strategy?.strategy === "package") {
    version = target.packages.find((pkg) => pkg.name === strategy.package)?.version ?? id;
  }
  return { id, date, version };
}

export interface Selection {
  historyGroups?: Array<HistoricalGroup>;
  output: OutputConfig;
  pkg?: string;
  release: Release & { id: string; date: string };
  sources: Map<string, string>;
}

function select(project: Project, output: OutputConfig, options: PreviewOptions, date: string) {
  const matches = output.packages && packageMatcher(output.packages);
  const accepts = (category: string) => !output.categories || output.categories.includes(category);
  const categories = project.settings.categories.filter(accepts);
  const results: Array<Selection> = [];
  for (const target of targets(project, output, options)) {
    const sources = new Map<string, string>();
    const packages: Array<ReleasePackage> = [];
    const namesBySource = new Map<string, Array<string>>();
    for (const pkg of target.packages) {
      if (matches && !matches(pkg.name)) {
        continue;
      }
      const changesetIds = pkg.changesetIds.filter((id) =>
        project.notes.get(id)?.some((entry) => accepts(entry.category)),
      );
      const dependencies = accepts("Dependencies") ? pkg.dependencies : {};
      const maintenance = !pkg.changesetIds.length && !Object.keys(pkg.dependencies).length;
      if (
        !changesetIds.length &&
        !Object.keys(dependencies).length &&
        !(maintenance && accepts("Maintenance"))
      ) {
        continue;
      }
      packages.push({ ...pkg, changesetIds, dependencies });
      for (const id of changesetIds) {
        const names = namesBySource.get(id) ?? [];
        names.push(pkg.name);
        namesBySource.set(id, names);
      }
    }
    if (!packages.length) {
      continue;
    }
    const entries: Array<ReleaseEntry> = [];
    for (const [id, items] of project.notes) {
      const names = namesBySource.get(id);
      if (!names) {
        continue;
      }
      for (const entry of items) {
        if (!accepts(entry.category)) {
          continue;
        }
        sources.set(entry.id, id);
        entries.push({ ...entry, packages: names });
      }
    }
    const { title, group, pkg } = target;
    const release = {
      ...identity(project, target, date),
      ...(project.channel ? { channel: project.channel } : null),
      title,
      group,
      packages,
      entries,
      categories,
    };
    results.push({ output, pkg: pkg?.name, release, sources });
  }
  return results;
}

function checkCoverage(project: Project, selections: Array<Selection>) {
  const covered = new Map<string, Set<string>>();
  for (const { release } of selections) {
    for (const pkg of release.packages) {
      if (!covered.has(pkg.name)) {
        covered.set(pkg.name, new Set());
      }
    }
    for (const entry of release.entries) {
      for (const name of entry.packages) {
        covered.get(name)?.add(entry.id);
      }
    }
  }
  const missing = project.releases.filter((pkg) => !covered.has(pkg.name));
  if (missing.length) {
    throw new Error(
      `No release output configured for ${missing.map((pkg) => pkg.name).join(", ")}. Add a package or workspace output.`,
    );
  }
  for (const pkg of project.releases) {
    for (const id of pkg.changesetIds) {
      for (const entry of project.notes.get(id) ?? []) {
        if (!covered.get(pkg.name)?.has(entry.id)) {
          throw new Error(
            `.changeset/${id}.md: All outputs exclude "${entry.category}" for ${pkg.name}. Add an unfiltered output or adjust the filters.`,
          );
        }
      }
    }
  }
}

export function selections(project: Project, options: PreviewOptions) {
  const date = new Date().toISOString().slice(0, 10);
  const scoped = options.format || options.group || options.package;
  const outputs: ReadonlyArray<OutputConfig> = scoped
    ? [{ type: options.format ?? "markdown" }]
    : project.settings.outputs;
  const results = outputs.flatMap((output) => select(project, output, options, date));
  if (scoped) {
    return results;
  }
  checkCoverage(project, results);
  const { history } = project.settings;
  if (history && !project.snapshot) {
    const [archive] = select(project, { type: "json", ...history }, options, date);
    if (archive) {
      archive.historyGroups = groupTargets(project).map((target) => {
        const { id, version } = identity(project, target, date);
        return {
          key: target.group,
          id,
          version,
          title: target.title,
          packages: target.packages.map((pkg) => pkg.name),
        };
      });
      results.push(archive);
    }
  }
  return results;
}
