import path from "node:path";

import { getAttributions } from "./attribution";
import { comparisonLinks } from "./compare";
import { outputPath } from "./config";
import { appendHistory } from "./history";
import { entryDetail, insertRelease, renderMarkdown, referenced } from "./notes";
import type { Project } from "./plan";
import { selections } from "./selection";
import type { Selection } from "./selection";
import { renderPage } from "./template";
import type { Output, PreviewOptions, RenderOptions } from "./types";

function destination(project: Project, { output, pkg, release }: Selection) {
  const dir = pkg && project.byName.get(pkg)?.dir;
  const prefix = dir ? "{packageDir}/" : release.group ? "{group}/" : "";
  const file =
    output.type === "changelog"
      ? "CHANGELOG.md"
      : output.type === "json"
        ? "release.json"
        : output.type === "mdx"
          ? "release.mdx"
          : "release.md";
  const template = output.path ?? prefix + file;
  const expanded = template
    .replaceAll("{channel}", () => release.channel ?? "stable")
    .replaceAll("{version}", () => release.version)
    .replaceAll("{id}", () => release.id)
    .replaceAll("{date}", () => release.date)
    .replaceAll("{group}", () => release.group ?? "{group}")
    .replaceAll("{package}", () => pkg ?? "{package}")
    .replaceAll("{packageDir}", () =>
      dir ? path.relative(project.root, dir) || "." : "{packageDir}",
    );
  return outputPath(project.root, expanded, template);
}

async function render(project: Project, selection: Selection, file: string) {
  const { output, release, pkg } = selection;
  const options: RenderOptions = {
    packages: !pkg,
    products: output.groupBy
      ? [...project.settings.groups.values()].map(({ title, members }) => ({
          title,
          packages: [...members],
        }))
      : undefined,
    detail: output.detail ?? "full",
    attribution: output.attribution ?? (output.type === "github" ? "inline" : "collective"),
  };
  if (output.type === "custom" && output.render) {
    const copy = structuredClone(release);
    return output.render(copy, {
      path: file,
      package: pkg,
      renderMarkdown: (overrides) => renderMarkdown(copy, { ...options, ...overrides }),
    });
  }
  if (output.type === "json") {
    const entries = release.entries.map((entry) => {
      const detail = entryDetail(entry, options.detail);
      const summary = detail === "compact" && entry.title ? undefined : entry.summary;
      const details = detail === "full" ? entry.details : undefined;
      return {
        ...entry,
        summary,
        details,
        footnotes: referenced([entry.title, summary, details].join("\n"), entry.footnotes),
      };
    });
    return JSON.stringify({ schemaVersion: 1, ...release, entries }, null, 2) + "\n";
  }
  const body = renderMarkdown(release, options);
  if (output.type === "changelog") {
    return `## ${release.version}\n\n${body}\n`;
  }
  if (output.type === "github") {
    if (!output.compare) {
      return body + "\n";
    }
    const { attribution } = project.settings;
    const repository =
      (attribution ? attribution.repository : undefined) ??
      process.env.GITHUB_REPOSITORY ??
      project.repository;
    const links = comparisonLinks(release.packages, repository, output.compare, project.monorepo);
    return `${body}\n\n${links}\n`;
  }
  return renderPage(selection, body);
}

export interface Draft extends Output {
  merge?: (before: string | null) => string;
}

export async function drafts(project: Project, options: PreviewOptions, writing = false) {
  const { root, settings, plan } = project;
  if (options.group && options.package) {
    throw new Error("Select either a group or a package.");
  }
  const tasks = selections(project, options);
  if (!tasks.length) {
    return [];
  }
  const creditIds = new Set(
    tasks
      .filter(({ output }) => output.attribution !== false)
      .flatMap(({ sources }) => [...sources.values()]),
  );
  const showFirst = (task: Selection) =>
    task.output.attribution !== false &&
    task.output.attribution !== "minimal" &&
    (task.output.firstTimeContributors ??
      (settings.attribution && settings.attribution.firstTimeContributors));
  const firstIds = new Set(tasks.filter(showFirst).flatMap(({ sources }) => [...sources.values()]));
  const credits = await getAttributions(
    root,
    plan.changesets.filter((c) => creditIds.has(c.id)),
    settings.attribution && { ...settings.attribution, firstTimeContributors: firstIds.size > 0 },
    project.repository,
    { offline: options.offline, writing, firstIds },
  );
  const paths = new Set<string>();
  const results: Array<Draft> = [];
  for (const task of tasks) {
    const { output, release, sources } = task;
    const file = destination(project, task);
    if (paths.has(file.toLowerCase())) {
      throw new Error(`Multiple outputs target ${file}.`);
    }
    paths.add(file.toLowerCase());
    const sourceOf = (id: string) => {
      const source = sources.get(id);
      if (source === undefined) {
        throw new Error(`Missing changeset source for entry ${id}.`);
      }
      return source;
    };
    if (output.attribution !== false) {
      for (const entry of release.entries) {
        const source = sourceOf(entry.id);
        const credit = credits.get(source);
        if (!credit) {
          continue;
        }
        if (output.attribution === "minimal") {
          const { pr, issues, repository } = credit;
          if (pr || issues?.length) {
            entry.attribution = { pr, issues, repository, contributors: [] };
          }
        } else {
          entry.attribution = { ...credit };
          if (!(task.historyGroups ? firstIds.has(source) : showFirst(task))) {
            delete entry.attribution.firstTimeContributor;
          }
        }
      }
    }
    if (task.historyGroups) {
      const record = {
        ...release,
        groups: task.historyGroups,
        entries: release.entries.map((entry) => ({
          ...entry,
          changesetId: sourceOf(entry.id),
        })),
      };
      const merge = (before: string | null) => appendHistory(file, before, record);
      results.push({ path: file, content: merge(null), merge });
      continue;
    }
    const content = await render(project, task, file);
    if (typeof content !== "string" || !content.trim()) {
      throw new Error(`Empty output for ${file}.`);
    }
    results.push({
      path: file,
      content,
      merge:
        output.type === "changelog"
          ? (before) =>
              insertRelease(
                before ?? "",
                release.title,
                release.version,
                content.slice(content.indexOf("\n") + 1).trimStart(),
              )
          : undefined,
    });
  }
  return results;
}
