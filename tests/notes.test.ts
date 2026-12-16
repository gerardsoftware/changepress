import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import { describe, expect, it } from "vitest";

import { insertRelease, parseNotes, renderMarkdown } from "../src/notes";
import type { Release, RenderOptions } from "../src/types";

const Categories = [
  "New Features",
  "Improvements",
  "Bug Fixes",
  "Security",
  "Breaking Changes",
  "Platform",
];
const Full: RenderOptions = { packages: false, detail: "full", attribution: "collective" };

function release(body: string): Release {
  const source = `---\n"@example/core": patch\n---\n\n${body}`;
  const entries = parseNotes(".changeset/example.md", source, Categories);
  return {
    categories: Categories,
    title: "@example/core",
    version: "1.2.1",
    packages: [
      {
        name: "@example/core",
        version: "1.2.1",
        oldVersion: "1.2.0",
        type: "patch",
        changesetIds: ["example"],
        dependencies: {},
      },
    ],
    entries: entries.map((entry) => ({
      ...entry,
      packages: ["@example/core"],
      attribution: { repository: "acme/project", pr: 42, contributors: ["zoe", "Alice"] },
    })),
  };
}

describe("release notes", () => {
  it.each([
    ["## Bug Fixes\n\n### Valid\n\nFixed.\n\n## Fixess", "example.md:11: Choose a ## category"],
    ["### Missing category", "example.md:5: Start a section"],
    ["## Bug Fixes\n\n## Improvements", "example.md:5: Add a ### change title"],
    ["## Bug Fixes\n\n###\n\nText.", "example.md:7: Add a change title"],
    ["## Bug Fixes\n\n### Fix\n\n- Details", "example.md:7: Write a summary paragraph"],
  ])("rejects invalid Markdown at the source line in %s", (body, message) => {
    expect(() => release(body)).toThrow(message);
  });

  it("keeps each summary footnote with its own source in abbreviated releases", () => {
    const data = release("First[^1].\n\nUnrelated.\n\n[^1]: First source.");
    const [other] = parseNotes(
      "other.md",
      "---\nexample: patch\n---\n\nSecond[^1].\n\n[^1]: Second source.",
      Categories,
    );
    data.entries.push({ ...other!, packages: [] });
    const notes = renderMarkdown(data, { ...Full, detail: "standard" });
    expect(notes).not.toContain("Unrelated.");
    const labels = [...notes.matchAll(/\[\^([^\]]+)\]\./g)].map((match) => match[1]);
    expect(new Set(labels).size).toBe(2);
    expect(notes).toContain(`[^${labels[0]}]: First source.`);
    expect(notes).toContain(`[^${labels[1]}]: Second source.`);
    const migration = release("Updated.\n\nSee steps[^1].\n\n[^1]: Migration: Run setup.");
    expect(renderMarkdown(migration, { ...Full, detail: "standard" })).toContain(
      "Migration: Run setup.",
    );
  });

  it("keeps GFM details inside the correct bullet across reordered sections", () => {
    const notes = renderMarkdown(
      release(`## Bug Fixes

### Isolation

Use the worktree hash once.

## New Features

### Service Scripts

Run \`example run\` with [profiles](https://example.com).

Choose a service.

- Web
- API

\`\`\`sh
## This is a comment
example run web test
\`\`\`

| Service | Script |
| ------- | ------ |
| web     | test   |

### Routes

Open the app URL.`),
      Full,
    );

    expect(notes).toContain(
      "- **Service Scripts** — Run `example run` with [profiles](https://example.com). ([#42](https://github.com/acme/project/pull/42))",
    );
    expect(notes.match(/\/pull\/42/g)).toHaveLength(3);
    expect(notes.split("### Contributors\n\n")[1]).toBe(
      "[@Alice](https://github.com/Alice), [@zoe](https://github.com/zoe)",
    );
    const { children } = fromMarkdown(notes, {
      extensions: [gfm()],
      mdastExtensions: [gfmFromMarkdown()],
    });
    expect(
      children.flatMap((node) => (node.type === "heading" ? [node.children] : [])),
    ).toMatchObject([
      [{ value: "New Features" }],
      [{ value: "Bug Fixes" }],
      [{ value: "Contributors" }],
    ]);
    const lists = children.filter((node) => node.type === "list");
    expect(lists.map((list) => list.children.length)).toEqual([2, 1]);
    expect(lists[0]?.children[0]?.children.map((node) => node.type)).toEqual([
      "paragraph",
      "paragraph",
      "list",
      "code",
      "table",
    ]);
  });

  it("renders separate entries with identical wording and the same PR", () => {
    const plan = release(
      "## Bug Fixes\n\n### CLI\n\nRead files locally.\n\n### API\n\nRead files locally.",
    );
    expect(plan.entries.map((entry) => entry.id)).toEqual(["example:0", "example:1"]);
    const notes = renderMarkdown(plan, { ...Full, attribution: "inline", packages: true });
    expect(notes.match(/Read files locally\./g)).toHaveLength(2);
    expect(notes.match(/\[@Alice\]/g)).toHaveLength(2);
    expect(notes).toContain("`@example/core@1.2.1`");
    expect(notes).not.toContain("### Contributors");
  });

  it("includes a plain changeset's summary even in compact output", () => {
    const plan = release("Recover failed sessions.\n\nOnly active sessions are restored.");
    const compact = renderMarkdown(plan, { ...Full, detail: "compact", attribution: false });
    expect(compact).toBe("### Improvements\n\n- Recover failed sessions.");
  });

  it.each(["Breaking Changes", "Security"])(
    "keeps all %s instructions in short outputs",
    (category) => {
      const plan = release(
        `## ${category}\n\n### Keys\n\nRotate the keys.\n\nRun \`rotate\` first.`,
      );
      for (const detail of ["compact", "standard"] as const) {
        expect(renderMarkdown(plan, { ...Full, detail })).toBe(renderMarkdown(plan, Full));
      }
    },
  );

  it.each([
    "> [!WARNING]\n> Save the original.",
    "> [!IMPORTANT]\n> Save the original.",
    "> [!CAUTION]\n> Save the original.",
    "#### Migration steps",
    "**Warning:** Save the original.",
    "- **Action required**: Save the original.",
  ])("keeps critical instructions local to the marked entry in %s", (marker) => {
    const plan = release(`## Platform

### Format

The file format has changed.

${marker}

1. Back up your files.
2. Run \`convert\`.

### Example

Ordinary summary.

\`\`\`md
> [!WARNING]
#### Migration
\`\`\``);
    const compact = renderMarkdown(plan, { ...Full, detail: "compact", attribution: false });
    expect(compact).toContain("The file format has changed.");
    if (marker.startsWith(">")) {
      expect(compact).toContain(marker.replace("\n", "\n  "));
    }
    expect(compact).toContain("Back up your files.");
    expect(compact).toContain("Run `convert`.");
    expect(compact).toContain("**Example**");
    expect(compact).not.toContain("Ordinary summary.");
    expect(compact).not.toContain("```md");
  });

  it("preserves warnings and follow-up instructions in plain changesets", () => {
    const plan = release("Files now use UTF-8.\n\n**Warning:** Convert legacy files first.");
    expect(renderMarkdown(plan, { ...Full, detail: "standard" })).toContain(
      "Convert legacy files first.",
    );
  });

  it("explains releases that have no authored changes", () => {
    const plan = release("Update profiles.");
    plan.packages.push(
      {
        name: "cli",
        oldVersion: "2.0.0",
        version: "2.0.1",
        type: "patch",
        changesetIds: [],
        dependencies: { "@example/core": "1.2.1" },
      },
      {
        name: "tools",
        oldVersion: "1.2.0",
        version: "1.2.1",
        type: "patch",
        changesetIds: [],
        dependencies: {},
      },
    );
    const notes = renderMarkdown(plan, { ...Full, packages: true });
    expect(notes).toContain("### Dependencies\n\n- `cli@2.0.1` — Updated `@example/core@1.2.1`.");
    expect(notes).toContain("### Maintenance\n\n- `tools@1.2.1` — Maintenance release.");
  });

  it("inserts a release after the preamble without rewriting previous entries", () => {
    const header =
      "# Project\n\nSee [releases](https://example.com).\n\n## [Unreleased]\n\n- Pending.\n\n";
    const previous = "## 0.1.0\n\n- Original *notes*.\n";
    const notes = "### Bug Fixes\n\n- **Proxy** — Keep the proxy alive.";
    expect(insertRelease(header + previous, "@example/core", "0.1.1", notes)).toBe(
      `${header}## 0.1.1\n\n${notes}\n\n${previous}`,
    );
  });
});

function linkedNote(site: string) {
  return release(`## New Features

### [Profiles][guide]

Read [the guide][guide] or view ![profiles][image].

[guide]: https://${site}.example/guide "Guide"
[image]: https://${site}.example/image.png`);
}

it("resolves each document's links and images before summaries are combined", () => {
  const combined = linkedNote("one");
  combined.entries.push(...linkedNote("two").entries);
  const summary = renderMarkdown(combined, { ...Full, detail: "standard" });
  for (const site of ["one", "two"]) {
    expect(summary).toContain(`[the guide](https://${site}.example/guide "Guide")`);
    expect(summary).toContain(`![profiles](https://${site}.example/image.png)`);
    expect(summary).toContain(`[Profiles](https://${site}.example/guide "Guide")`);
  }
  expect(summary).not.toContain("[guide]");
});

it("recognizes each first merged PR once and keeps display names literal", () => {
  const plan = release("## Bug Fixes\n\n### CLI\n\nFixed.\n\n### SDK\n\nFixed.");
  for (const entry of plan.entries) {
    entry.attribution = {
      repository: "demo/app",
      pr: 42,
      contributors: ["Jo"],
      firstTimeContributor: "Jo",
      people: [{ name: "Pat *Lee*", role: "coauthor" }],
    };
  }
  const rendered = renderMarkdown(plan, Full);
  expect(rendered.match(/first merged pull request/g)).toHaveLength(1);
  expect(rendered).toContain(String.raw`Pat \*Lee\*`);
  expect(renderMarkdown(plan, { ...Full, attribution: "minimal" })).not.toContain("Jo");
});
