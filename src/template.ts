import type { Nodes } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { toMarkdown } from "mdast-util-to-markdown";

import type { OutputConfig } from "./config";
import type { Selection } from "./selection";

const Placeholder = /\{\{(\w+)\}\}/g;
const DefaultPage = "# {{title}} {{version}}\n\n{{content}}";

export function validateTemplate(output: OutputConfig) {
  const { template, frontmatter } = output;
  if (template === undefined && frontmatter === undefined) {
    return;
  }
  if (output.type !== "markdown" && output.type !== "mdx") {
    throw new Error("Use template and frontmatter only with Markdown or MDX outputs.");
  }
  const fields = new Set(["title", "version", "date", "id", "channel"]);
  if (output.group || output.scope === "group") {
    fields.add("group");
  }
  if (output.scope === "package") {
    fields.add("package");
  }
  const validate = (text: string) => {
    for (const [token, field] of text.matchAll(Placeholder)) {
      if (!field || !fields.has(field)) {
        throw new Error(`Unknown or unavailable template field ${token}.`);
      }
    }
  };
  if (frontmatter && typeof frontmatter === "object") {
    for (const [key, value] of Object.entries(frontmatter)) {
      if (!/^[a-zA-Z_][\w-]*$/.test(key)) {
        throw new Error(`Invalid frontmatter key "${key}".`);
      }
      if (typeof value === "string") {
        validate(value);
      }
    }
  }
  if (template !== undefined && template !== "docs") {
    if (template.split("{{content}}").length !== 2) {
      throw new Error("Include {{content}} exactly once in the page template.");
    }
    validate(template.replace("{{content}}", ""));
  }
}

// Treat notes as Markdown text, never as JSX or JavaScript. Keep the template
// itself available for components, and leave fenced and inline code verbatim.
function mdxText(text: string) {
  return (
    text
      // A Markdown escape belongs to the character it protects. Keep literal backslash pairs.
      .replaceAll(/\\\\|\\?([<{])/g, (match, char: string | undefined) => {
        if (!char) {
          return match;
        }
        return char === "<" ? "&lt;" : "&#123;";
      })
      .replaceAll(
        /^(\s*)(import|export)(?=\s)/gm,
        (_, indent, keyword: string) =>
          indent + "&#" + keyword.charCodeAt(0) + ";" + keyword.slice(1),
      )
  );
}

function mdxBody(body: string) {
  let cursor = 0;
  let result = "";
  function keep(start: number, end: number, value = body.slice(start, end)) {
    result += mdxText(body.slice(cursor, start)) + value;
    cursor = end;
  }
  function visit(node: Nodes) {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start === undefined || end === undefined) {
      return;
    }
    if (node.type === "code" || node.type === "inlineCode") {
      return keep(start, end);
    }
    if (node.type === "link" && body[start] === "<") {
      return keep(start, end, mdxText(toMarkdown(node, { resourceLink: true }).trimEnd()));
    }
    if ("children" in node) {
      for (const child of node.children) {
        visit(child);
      }
    }
    // A destination with spaces uses angle delimiters even in MDX.
    if (node.type === "link" || node.type === "image") {
      const labelEnd =
        node.type === "link"
          ? (node.children.at(-1)?.position?.end.offset ?? start + 1)
          : start + (body.slice(start, end).match(/^!\[(?:\\[\s\S]|[^\]\\])*/)?.[0].length ?? 0);
      if (body.startsWith("](<", labelEnd)) {
        keep(labelEnd + 2, labelEnd + 3);
      }
    }
  }
  visit(fromMarkdown(body));
  return result + mdxText(body.slice(cursor));
}

export function renderPage({ output, release, pkg }: Selection, body: string) {
  const { title, version, date, id, group } = release;
  const fields = {
    title,
    version,
    date,
    id,
    group: group ?? "",
    channel: release.channel ?? "stable",
    package: pkg ?? "",
  };
  const mdx = output.type === "mdx";
  const docs = output.template === "docs" || (mdx && output.template === undefined);
  const template = docs ? "{{content}}" : (output.template ?? DefaultPage);
  const content = mdx ? mdxBody(body) : body;
  const page = template.replaceAll(Placeholder, (_, key: keyof typeof fields | "content") => {
    if (key === "content") {
      return content;
    }
    return mdx ? mdxText(fields[key]) : fields[key];
  });
  const frontmatter = output.frontmatter ?? (docs || mdx);
  if (!frontmatter) {
    return page.trimEnd() + "\n";
  }
  const metadata = {
    title: "{{title}} {{version}}",
    version,
    date,
    ...(typeof frontmatter === "object" ? frontmatter : null),
  };
  // JSON scalar quoting also protects YAML strings containing colons, dates and line breaks.
  const lines = Object.entries(metadata).map(([key, value]) => {
    const resolved =
      typeof value === "string"
        ? value.replaceAll(Placeholder, (_, field: keyof typeof fields) => fields[field])
        : value;
    return `${key}: ${JSON.stringify(resolved)}`;
  });
  return `---\n${lines.join("\n")}\n---\n\n${page.trimEnd()}\n`;
}
