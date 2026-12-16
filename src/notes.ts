import { createHash } from "node:crypto";
import { basename } from "node:path";

import { parseChangesetFile } from "@changesets/parse";
import type { Blockquote, Definition, Heading, Paragraph, RootContent } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown, gfmToMarkdown } from "mdast-util-gfm";
import { defaultHandlers, toMarkdown } from "mdast-util-to-markdown";
import { gfm } from "micromark-extension-gfm";

import type { Attribution, Entry, Release, ReleaseEntry, RenderOptions } from "./types";

function readSummary(file: string, contents: string) {
  try {
    return parseChangesetFile(contents).summary;
  } catch (error) {
    throw new Error(`${file}:1: ${error instanceof Error ? error.message : String(error)}`, {
      cause: error,
    });
  }
}

// Definitions belong to a single document. Resolve them before dropping details
// or combining entries from different notes that reuse the same label.
export function inlineReferences(children: Array<RootContent>, source: string) {
  const footnotes: Record<string, string> = {};
  const criticalIds = new Set<string>();
  const label = (id: string) =>
    createHash("sha256")
      .update(JSON.stringify([source, id]))
      .digest("hex")
      .slice(0, 12);
  const definitions = new Map<string, Definition>();
  function collect(nodes: Array<RootContent>) {
    for (const node of nodes) {
      if (node.type === "definition" && !definitions.has(node.identifier)) {
        definitions.set(node.identifier, node);
      }
      if ("children" in node) {
        collect(node.children);
      }
    }
  }
  function resolve(nodes: Array<RootContent>) {
    for (let i = nodes.length - 1; i >= 0; i--) {
      const node = nodes[i];
      if (!node) {
        continue;
      }
      if ("children" in node) {
        resolve(node.children);
      }
      if (node.type === "footnoteReference" || node.type === "footnoteDefinition") {
        node.label = node.identifier = label(node.identifier);
        if (node.type === "footnoteDefinition") {
          if (criticalBlock(node)) {
            criticalIds.add(node.identifier);
          }
          footnotes[node.identifier] = markdown([node]);
          nodes.splice(i, 1);
        }
      }
      if (node.type === "definition") {
        nodes.splice(i, 1);
      }
      if (node.type !== "linkReference" && node.type !== "imageReference") {
        continue;
      }
      const definition = definitions.get(node.identifier);
      if (!definition) {
        continue;
      }
      const { url, title } = definition;
      nodes[i] =
        node.type === "linkReference"
          ? { type: "link", url, title, children: node.children }
          : { type: "image", url, title, alt: node.alt };
    }
  }
  collect(children);
  resolve(children);
  return { definitions: footnotes, criticalIds };
}

// Keep only the definitions needed by this entry or abbreviated output.
export function referenced(text: string, definitions: Record<string, string> = {}) {
  if (!Object.keys(definitions).length) {
    return;
  }
  const result: Record<string, string> = {};
  function visit(body: string) {
    for (const ref of body.match(/\[\^[a-f0-9]+\]/g) ?? []) {
      const id = ref.slice(2, -1);
      const value = definitions[id];
      if (value && !result[id]) {
        result[id] = value;
        visit(value);
      }
    }
  }
  visit(text);
  return Object.keys(result).length ? result : undefined;
}

export function markdown(children: Array<RootContent>) {
  return toMarkdown(
    { type: "root", children },
    {
      extensions: [gfmToMarkdown()],
      bullet: "-",
      listItemIndent: "one",
      fences: true,
      handlers: {
        blockquote(node: Blockquote, parent, state, info) {
          // Keep GitHub alert syntax intact without changing examples inside code blocks.
          return defaultHandlers
            .blockquote(node, parent, state, info)
            .replace(/^> \\(\[!(?:WARNING|CAUTION|IMPORTANT|NOTE|TIP)\])/i, "> $1");
        },
      },
    },
  ).trimEnd();
}

const CriticalLabel =
  /^(?:breaking changes?|security|warnings?|caution|important|migration(?: guide| steps| notes)?|upgrade (?:guide|steps|instructions)|action required)(?:\s*:|$)/i;

function leadingText(node: RootContent | undefined): string {
  if (!node) {
    return "";
  }
  if (node.type === "text") {
    return node.value;
  }
  return "children" in node ? leadingText(node.children[0]) : "";
}

function criticalBlock(node: RootContent): boolean {
  if (node.type === "heading" || node.type === "paragraph") {
    const text = leadingText(node).trim();
    if (node.type === "heading" && /^(?:migration|migrating|upgrading)\b/i.test(text)) {
      return true;
    }
    return CriticalLabel.test(text) || /^\[!(?:WARNING|IMPORTANT|CAUTION)\]/i.test(text);
  }
  return "children" in node && node.children.some(criticalBlock);
}

function makeEntry(
  id: string,
  category: string,
  title: Heading | undefined,
  summary: Paragraph,
  details: Array<RootContent>,
  { definitions, criticalIds }: ReturnType<typeof inlineReferences>,
): Entry {
  // Keep the whole entry so a warning and the instructions that follow stay together.
  const critical =
    CriticalLabel.test(category) ||
    (title && criticalBlock(title)) ||
    criticalBlock(summary) ||
    details.some(criticalBlock);
  const entry: Entry = {
    id,
    category,
    title: title ? markdown([{ type: "paragraph", children: title.children }]) : "",
    summary: markdown([summary]),
    details: markdown(details),
    ...(critical ? { critical: true } : null),
  };
  const footnotes = referenced([entry.title, entry.summary, entry.details].join("\n"), definitions);
  if (footnotes) {
    entry.footnotes = footnotes;
    if (Object.keys(footnotes).some((key) => criticalIds.has(key))) {
      entry.critical = true;
    }
  }
  return entry;
}

export function entryDetail(
  entry: Entry,
  detail: RenderOptions["detail"],
): RenderOptions["detail"] {
  return entry.critical || CriticalLabel.test(entry.category) ? "full" : detail;
}

export function parseNotes(
  file: string,
  contents: string,
  categories: ReadonlyArray<string>,
): Array<Entry> {
  return parseSummary(file, contents, readSummary(file, contents), categories);
}

export function parseSummary(
  file: string,
  contents: string,
  summary: string,
  categories: ReadonlyArray<string>,
): Array<Entry> {
  if (!contents.trimStart().startsWith("---")) {
    throw new Error(`${file}:1: Start with --- and the package version bumps.`);
  }
  const { children } = fromMarkdown(summary, {
    extensions: [gfm()],
    mdastExtensions: [gfmFromMarkdown()],
  });
  const source = basename(file, ".md");
  const definitions = inlineReferences(children, source + "\0" + summary);
  const offset = summary
    ? contents.trimEnd().slice(0, -summary.length).split("\n").length - 1
    : contents.trimEnd().split("\n").length;
  // An ordinary Changesets paragraph is valid, but a misspelled category must never fall back to it.
  if (!children.some((node) => node.type === "heading" && node.depth <= 3)) {
    const [first, ...details] = children;
    if (first?.type !== "paragraph") {
      throw new Error(
        `${file}:${offset + 1}: Write a summary paragraph or start with a ## category.`,
      );
    }
    const category = categories.includes("Improvements")
      ? "Improvements"
      : (categories[0] ?? "Improvements");
    return [makeEntry(`${source}:0`, category, undefined, first, details, definitions)];
  }

  const entries: Array<{
    category: string;
    title: Heading;
    summary: Paragraph;
    details: Array<RootContent>;
  }> = [];
  let category: string | undefined;
  for (const [index, node] of children.entries()) {
    const location = `${file}:${offset + (node.position?.start.line ?? 1)}`;
    const next = children[index + 1];
    if (node.type === "heading" && node.depth === 2) {
      const [label] = node.children;
      // GFM turns even escaped email addresses and URLs into links. Only accept
      // the exact serialized heading in that case, never an arbitrary link's text.
      const raw = summary.slice(node.position?.start.offset, node.position?.end.offset);
      category =
        node.children.length === 1 && label?.type === "text"
          ? categories.find((name) => label.value === name)
          : categories.find((name) => raw === `## ${categoryLabel(name)}`);
      if (!category) {
        throw new Error(`${location}: Choose a ## category from ${categories.join(", ")}.`);
      }
      if (next?.type !== "heading" || next.depth !== 3) {
        throw new Error(`${location}: Add a ### change title under ${category}.`);
      }
    } else if (!category || (node.type === "heading" && node.depth === 1)) {
      throw new Error(`${location}: Start a section with a ## category.`);
    } else if (node.type === "heading" && node.depth === 3) {
      if (!node.children.length) {
        throw new Error(`${location}: Add a change title after ###.`);
      }
      if (next?.type !== "paragraph") {
        throw new Error(`${location}: Write a summary paragraph immediately after the title.`);
      }
      entries.push({ category, title: node, summary: next, details: [] });
    } else {
      const entry = entries.at(-1);
      if (entry && node !== entry.summary) {
        entry.details.push(node);
      }
    }
  }
  return entries.map(({ category, title, summary, details }, index) =>
    makeEntry(`${source}:${index}`, category, title, summary, details, definitions),
  );
}

export function categoryLabel(value: string) {
  return markdown([{ type: "heading", depth: 2, children: [{ type: "text", value }] }]).slice(
    "## ".length,
  );
}

function literal(value: string) {
  return value.replaceAll(/[\\`*_{}[\]()<>~|]/g, String.raw`\$&`);
}

function profile(login: string) {
  const bot = login.match(/^(.+)\[bot\]$/i);
  const url = bot ? `https://github.com/apps/${bot[1]}` : `https://github.com/${login}`;
  return `[@${literal(login)}](${url})`;
}

function contributorLinks(credits: Array<Attribution>) {
  const people = new Map<string, string>();
  for (const credit of credits) {
    for (const login of credit.contributors) {
      people.set(login.toLowerCase(), profile(login));
    }
    for (const { name } of credit.people ?? []) {
      if (name && !people.has(name.toLowerCase())) {
        people.set(name.toLowerCase(), literal(name));
      }
    }
  }
  return [...people]
    .sort(([a], [b]) => a.localeCompare(b, "en"))
    .map(([, label]) => label)
    .join(", ");
}

function reference(credit: Attribution, type: "pull" | "issues", number: number) {
  return credit.repository
    ? `[#${number}](https://github.com/${credit.repository}/${type}/${number})`
    : `#${number}`;
}

function acknowledgements(entries: Array<ReleaseEntry>, style: RenderOptions["attribution"]) {
  if (!style || style === "minimal") {
    return [];
  }
  const credits = entries.flatMap((entry) => entry.attribution ?? []);
  const first = new Map<string, string>();
  const thanks = new Map<string, string>();
  for (const credit of credits) {
    const login = credit.firstTimeContributor;
    if (login && credit.pr) {
      first.set(
        login.toLowerCase(),
        `- ${profile(login)} — first merged pull request ${reference(credit, "pull", credit.pr)}.`,
      );
    }
    for (const { user, reason } of credit.thanks ?? []) {
      thanks.set(`${user.toLowerCase()}:${reason}`, `- ${profile(user)} — ${literal(reason)}`);
    }
  }
  const sections: Array<string> = [];
  if (style === "collective") {
    const contributors = contributorLinks(credits);
    if (contributors) {
      sections.push(`### Contributors\n\n${contributors}`);
    }
  }
  if (first.size) {
    sections.push(`### New Contributors\n\n${[...first.values()].join("\n")}`);
  }
  if (thanks.size) {
    sections.push(`### Special Thanks\n\n${[...thanks.values()].join("\n")}`);
  }
  return sections;
}

function renderEntry(entry: ReleaseEntry, options: RenderOptions, labels: Map<string, string>) {
  const title = entry.title && `**${entry.title}**`;
  const detail = entryDetail(entry, options.detail);
  const links: Array<string> = [];
  let byline = "";
  if (options.attribution && entry.attribution) {
    const credit = entry.attribution;
    const pr = credit.pr && reference(credit, "pull", credit.pr);
    if (options.attribution === "github") {
      const people = contributorLinks([credit]);
      if (people) {
        byline += ` by ${people}`;
      }
      if (pr) {
        byline += ` in ${pr}`;
      }
    } else {
      if (pr) {
        links.push(pr);
      }
      if (options.attribution === "inline") {
        const people = contributorLinks([credit]);
        if (people) {
          links.push(people);
        }
      }
    }
    for (const issue of credit.issues ?? []) {
      links.push(reference(credit, "issues", issue));
    }
  }
  if (options.packages) {
    links.push(...entry.packages.map((name) => labels.get(name) ?? `\`${name}\``));
  }
  if (!title && byline) {
    links.unshift(byline.trim());
  }
  const summary = title
    ? title + byline + (detail === "compact" ? "" : ` — ${entry.summary}`)
    : entry.summary;
  const header = summary + (links.length ? ` (${links.join(", ")})` : "");
  const body = detail === "full" && entry.details ? `${header}\n\n${entry.details}` : header;
  // Indent every continuation block so code, tables and lists belong to the same bullet.
  return `- ${body.replaceAll(/\n(?=.)/g, "\n  ")}`;
}

function renderSections(release: Release, options: RenderOptions, labels: Map<string, string>) {
  const heading = options.products ? "####" : "###";
  const sections: Array<string> = [];
  for (const category of release.categories) {
    const items = release.entries
      .filter((entry) => entry.category === category)
      .map((entry) => renderEntry(entry, options, labels));
    if (items.length) {
      sections.push(`${heading} ${categoryLabel(category)}\n\n${items.join("\n\n")}`);
    }
  }

  const dependencies: Array<string> = [];
  const maintenance: Array<string> = [];
  for (const pkg of release.packages) {
    const updates = Object.entries(pkg.dependencies).map(
      ([name, version]) => `\`${name}@${version}\``,
    );
    const prefix = options.packages ? `${labels.get(pkg.name)} — ` : "";
    if (updates.length) {
      dependencies.push(`- ${prefix}Updated ${updates.join(", ")}.`);
    } else if (!pkg.changesetIds.length) {
      maintenance.push(`- ${prefix}Maintenance release.`);
    }
  }
  if (dependencies.length) {
    sections.push(`${heading} Dependencies\n\n${dependencies.join("\n")}`);
  }
  if (maintenance.length) {
    sections.push(`${heading} Maintenance\n\n${maintenance.join("\n")}`);
  }
  return sections.join("\n\n");
}

// Each source entry has one section, even when its packages span several products.
// Keep generated dependency and maintenance notices with their own package.
function productSections(release: Release, products: NonNullable<RenderOptions["products"]>) {
  const buckets = new Map<string, { order: number; section: Release }>();
  function bucket(names: Array<string>) {
    const matches = products.flatMap((product, index) =>
      product.packages.some((name) => names.includes(name))
        ? [{ index, title: product.title }]
        : [],
    );
    const key = matches.map(({ index }) => index).join(",");
    let found = buckets.get(key);
    if (!found) {
      const title = matches.map((match) => match.title).join(" + ") || "Other packages";
      found = {
        order: matches[0]?.index ?? products.length,
        section: { ...release, title, entries: [], packages: [] },
      };
      buckets.set(key, found);
    }
    return found.section;
  }
  for (const entry of release.entries) {
    bucket(entry.packages).entries.push(entry);
  }
  for (const pkg of release.packages) {
    bucket([pkg.name]).packages.push(pkg);
  }
  return [...buckets.values()].sort((a, b) => a.order - b.order).map(({ section }) => section);
}

export function renderMarkdown(release: Release, options: RenderOptions): string {
  const labels = new Map(
    release.packages.map((pkg) => [pkg.name, `\`${pkg.name}@${pkg.version}\``]),
  );
  const sections: Array<string> = [];
  if (options.products) {
    for (const product of productSections(release, options.products)) {
      const body = renderSections(product, options, labels);
      if (body) {
        sections.push(`### ${product.title}\n\n${body}`);
      }
    }
  } else {
    sections.push(renderSections(release, options, labels));
  }
  sections.push(...acknowledgements(release.entries, options.attribution));
  const definitions: Record<string, string> = {};
  for (const entry of release.entries) {
    Object.assign(definitions, entry.footnotes);
  }
  sections.push(...Object.values(referenced(sections.join("\n"), definitions) ?? {}));
  return sections.join("\n\n");
}

export function headingText(node: RootContent): string {
  return "children" in node
    ? node.children.map(headingText).join("")
    : "value" in node
      ? node.value
      : "";
}

export function isUnreleased(heading: string) {
  return /^\[?unreleased\]?$/i.test(heading);
}

export function insertRelease(
  history: string,
  title: string,
  version: string,
  notes: string,
): string {
  const first = fromMarkdown(history).children.find(
    (node) =>
      node.type === "heading" && node.depth === 2 && !isUnreleased(headingText(node).trim()),
  );
  const start = first?.position?.start.offset ?? history.length;
  const header = history.slice(0, start).trimEnd() || `# ${title}`;
  const previous = history.slice(start);
  return `${header}\n\n## ${version}\n\n${notes.trimEnd()}\n${previous ? `\n${previous}` : ""}`;
}
