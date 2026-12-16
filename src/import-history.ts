import { createHash } from "node:crypto";
import path from "node:path";

import { getPackages } from "@manypkg/get-packages";
import type { RootContent } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";

import { apply, readOutput } from "./apply";
import { readConfig } from "./config";
import { parseHistory, serializeHistory } from "./history";
import { headingText, inlineReferences, isUnreleased, markdown, referenced } from "./notes";
import type { FileChange, HistoricalRelease, ReleasePackage } from "./types";

export interface ImportHistoryOptions {
  cwd?: string;
  package?: string;
  all?: boolean;
  file?: string;
  date?: string;
  dryRun?: boolean;
}

// Accept plain Changesets headings and Keep a Changelog links, with an optional ISO date.
const Version =
  /^\[?v?(\d+\.\d+\.\d+(?:-([a-z0-9-]+)(?:\.[a-z0-9-]+)*)?(?:\+[a-z0-9.-]+)?)\]?(?:\s+(?:[-–—]\s*)?\(?(\d{4}-\d{2}-\d{2})\)?)?$/i;

interface ImportedRelease extends HistoricalRelease {
  packages: [ReleasePackage];
}

function parseChangelog(
  file: string,
  text: string,
  name: string,
  known: Map<string, HistoricalRelease>,
  fallback?: string,
) {
  const { children } = fromMarkdown(text, {
    extensions: [gfm()],
    mdastExtensions: [gfmFromMarkdown()],
  });
  const { definitions } = inlineReferences(children, file);
  const versions = new Set<string>();
  const records: Array<ImportedRelease> = [];
  let release: ImportedRelease | undefined;
  let category = "";
  let blocks: Array<RootContent> = [];

  function flush() {
    if (!release || !blocks.length) {
      return;
    }
    const { id: changesetId, entries } = release;
    const categoryName = category || "Release Notes";
    if (!release.categories.includes(categoryName)) {
      release.categories = [...release.categories, categoryName];
    }
    function entry(parts: Array<RootContent>) {
      const summary = markdown(parts.slice(0, 1));
      const details = markdown(parts.slice(1));
      entries.push({
        id: `${changesetId}:${entries.length}`,
        changesetId,
        category: categoryName,
        title: "",
        summary,
        details,
        footnotes: referenced(summary + "\n" + details, definitions),
        packages: [name],
      });
    }
    // Preserve ordered instructions and task lists. Ordinary release bullets are distinct changes.
    const [block] = blocks;
    if (
      blocks.length === 1 &&
      block?.type === "list" &&
      !block.ordered &&
      block.children.every(
        (item) => (item.checked === null || item.checked === undefined) && item.children.length,
      )
    ) {
      for (const item of block.children) {
        entry(item.children);
      }
    } else {
      entry(blocks);
    }
    blocks = [];
  }

  for (const node of children) {
    if (node.type === "heading" && node.depth === 2) {
      flush();
      category = "";
      const heading = headingText(node).trim();
      if (isUnreleased(heading)) {
        release = undefined;
        continue;
      }
      const match = Version.exec(heading);
      const at = `${file}:${node.position?.start.line ?? 1}`;
      if (!match?.[1]) {
        throw new Error(`${at}: Expected ## 1.2.3 or ## [1.2.3] - YYYY-MM-DD.`);
      }
      const version = match[1];
      if (versions.has(version)) {
        throw new Error(`${at}: Duplicate version ${version}.`);
      }
      versions.add(version);
      const date = match[3] ?? known.get(version)?.date ?? fallback;
      if (
        !date ||
        !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
        !Number.isFinite(Date.parse(date)) ||
        new Date(date).toISOString().slice(0, 10) !== date
      ) {
        throw new Error(
          `${at}: Use a valid release date or supply --date YYYY-MM-DD for undated headings.`,
        );
      }
      const id =
        "import-" +
        createHash("sha256")
          .update(JSON.stringify([name, version]))
          .digest("hex")
          .slice(0, 16);
      release = {
        id,
        date,
        version,
        channel: match[2],
        title: name,
        groups: [],
        categories: [],
        entries: [],
        packages: [
          {
            name,
            version,
            oldVersion: "0.0.0",
            type: "patch",
            changesetIds: [id],
            dependencies: {},
          },
        ],
      };
      records.push(release);
    } else if (release) {
      if (node.type === "heading" && node.depth === 3) {
        flush();
        category = headingText(node).trim();
      } else {
        blocks.push(node);
      }
    }
  }
  flush();
  if (!records.length) {
    throw new Error(`${file}: No released versions found.`);
  }
  for (const [index, record] of records.entries()) {
    const [pkg] = record.packages;
    // Changesets v2 could emit a version heading alone for a fixed-group bump.
    if (!record.entries.length) {
      record.categories = ["Release Notes"];
      pkg.changesetIds = [];
    }
    pkg.oldVersion = records[index + 1]?.version ?? "0.0.0";
    const [major, minor] = pkg.version.split(".");
    const [oldMajor, oldMinor] = pkg.oldVersion.split(".");
    pkg.type = major !== oldMajor ? "major" : minor !== oldMinor ? "minor" : "patch";
  }
  return records;
}

export async function importHistory(
  options: ImportHistoryOptions = {},
): Promise<Array<FileChange>> {
  const { rootDir: root, packages } = await getPackages(path.resolve(options.cwd ?? process.cwd()));
  const { history } = await readConfig(root);
  if (!history) {
    throw new Error("Enable history in your Changepress configuration before importing.");
  }
  if (options.all && (options.package || options.file)) {
    throw new Error("Use --all without --file or --package.");
  }
  if (!options.all && !options.package && packages.length !== 1) {
    throw new Error(
      "Select a package with --package or opt in to all workspace changelogs with --all.",
    );
  }
  const targets = packages.filter(
    (pkg) => !options.package || pkg.packageJson.name === options.package,
  );
  if (!targets.length) {
    throw new Error(`Unknown package "${options.package}".`);
  }
  const before = await readOutput(root, history.path);
  const existing = parseHistory(history.path, before);
  let merged = [...existing];
  const guards: Array<FileChange> = [];
  for (const pkg of targets) {
    const name = pkg.packageJson.name;
    const file = (options.file ?? path.relative(root, path.join(pkg.dir, "CHANGELOG.md")))
      .split(path.sep)
      .join("/");
    if (path.isAbsolute(file) || !/\.md$/i.test(file)) {
      throw new Error("Use a workspace-relative Markdown file.");
    }
    const contents = await readOutput(root, file);
    if (contents === null) {
      if (options.all) {
        continue;
      }
      throw new Error(`Missing ${file}.`);
    }
    guards.push({ path: file, before: contents, after: contents });
    const known = new Map(
      merged.flatMap((record) =>
        record.packages
          .filter((item) => item.name === name)
          .map((item) => [item.version, record] as const),
      ),
    );
    // Only package imports can move. Workspace releases anchor the order of other packages.
    const records = parseChangelog(file, contents, name, known, options.date);
    const days = new Map<string, Array<HistoricalRelease>>();
    const imports = new Set<HistoricalRelease>();
    const anchors = new Set<HistoricalRelease>();
    // Reverse each day's headings so the next record can be popped in source order.
    for (const record of records.reverse()) {
      const release = known.get(record.version) ?? record;
      const day = days.get(release.date) ?? [];
      day.push(release);
      days.set(release.date, day);
      if (release.id === record.id && release.packages.length === 1) {
        imports.add(release);
      } else {
        anchors.add(release);
      }
    }
    const ordered: Array<HistoricalRelease> = [];
    for (const release of merged) {
      const day = days.get(release.date);
      if (day && imports.has(release)) {
        // Reuse an imported slot only for another package-only heading.
        const next = day.at(-1);
        if (next && imports.has(next)) {
          ordered.push(next);
          day.pop();
        }
        continue;
      }
      if (day && anchors.has(release)) {
        let next = day.pop();
        while (next && imports.has(next)) {
          ordered.push(next);
          next = day.pop();
        }
        if (next !== release) {
          throw new Error(
            `${file}: Changelog headings conflict with the recorded workspace release order.`,
          );
        }
      }
      ordered.push(release);
    }
    for (const day of days.values()) {
      ordered.push(...day.reverse());
    }
    merged = ordered;
  }
  if (merged.length === existing.length && merged.every((item, i) => item === existing[i])) {
    return [];
  }
  merged.sort((a, b) => b.date.localeCompare(a.date));
  const after = serializeHistory(merged);
  parseHistory(history.path, after);
  const writes = [{ path: history.path, before, after }];
  if (!options.dryRun) {
    await apply({ root, writes, guards, outputs: [] });
  }
  return writes;
}
