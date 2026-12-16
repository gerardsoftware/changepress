import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

import { apply } from "../src/apply";
import {
  check,
  contributors,
  dryRun,
  history,
  plan,
  preview,
  renderMarkdown,
  version,
} from "../src/index";
import { init } from "../src/init";

let cwd: string;
const put = (file: string, content: string) => writeFile(path.join(cwd, file), content);
const read = (file: string) => readFile(path.join(cwd, file), "utf8");
const Change = `---
"@app/core": minor
"@app/cli": patch
_:
  contributors: [Ada]
---

## New Features

### Profiles

Switch profiles.

Use the new flag.
`;

beforeEach(async () => {
  cwd = await mkdtemp(path.join(tmpdir(), "changepress-"));
  await put(
    "package.json",
    JSON.stringify({ name: "app", type: "module", private: true, workspaces: ["packages/*"] }),
  );
  await put("package-lock.json", '{"lockfileVersion":3}');
  await mkdir(path.join(cwd, ".changeset"));
  await put(".changeset/config.json", JSON.stringify({ changelog: false, privatePackages: false }));
  for (const name of ["core", "cli", "tools"]) {
    await mkdir(path.join(cwd, "packages", name), { recursive: true });
    await put(
      `packages/${name}/package.json`,
      JSON.stringify({
        name: `@app/${name}`,
        version: name === "cli" ? "4.0.0" : "1.2.0",
        dependencies: name === "core" ? {} : { "@app/core": "1.2.0" },
      }),
    );
  }
  await put(".changeset/profiles.md", Change);
});

afterEach(async () => {
  await rm(cwd, { recursive: true, force: true });
});

it("previews without edits and writes the same releases, including dependency-only bumps", async () => {
  const history = "# Core\n\nSome text.\n\n## 1.2.0\n\n- Original *text*.\n";
  await put("packages/core/CHANGELOG.md", history);
  const options = { cwd, offline: true };
  expect((await plan(options)).map((p) => [p.name, p.version])).toEqual([
    ["@app/cli", "4.0.1"],
    ["@app/core", "1.3.0"],
    ["@app/tools", "1.2.1"],
  ]);
  const pending = await preview(options);
  expect(await read("packages/core/CHANGELOG.md")).toBe(history);
  expect(await read(".changeset/profiles.md")).toEqual(Change);
  expect(pending).toHaveLength(3);
  expect(pending[2]?.content).toContain("@app/core@1.3.0");
  await version(options);
  for (const output of pending) {
    expect(await read(output.path)).toContain(output.content);
  }
  expect(await read("packages/core/CHANGELOG.md")).toContain("## 1.2.0\n\n- Original *text*.\n");
  expect(JSON.parse(await read("packages/tools/package.json")).dependencies["@app/core"]).toBe(
    "1.3.0",
  );
  await expect(read(".changeset/profiles.md")).rejects.toMatchObject({ code: "ENOENT" });
  expect(await preview(options)).toEqual([]);
});

it("supports overlapping product groups and keeps each source entry once in the workspace", async () => {
  await put(
    "changepress.config.ts",
    `export default {
    groups: {sdk:{packages:["@app/co*"]}, cli:{packages:["@app/core","@app/cli"]}},
    outputs:[
      {type:"changelog"},
      {type:"markdown",scope:"group",path:"docs/{group}.md",detail:"standard"},
      {type:"json",path:"docs/feed.json"},
      {type:"github",path:"notes.md",attribution:false},
      {type:"custom",path:"titles.txt",render:(release) => release.entries.map(item=>item.title).join("\\n")}
    ]
  }`,
  );
  const pending = await preview({ cwd, offline: true, group: "sdk", format: "json" });
  expect(JSON.parse(pending[0]!.content).entries[0].packages).toEqual(["@app/core"]);
  await version({ cwd, offline: true });
  const feed = JSON.parse(await read("docs/feed.json"));
  expect(feed.entries).toHaveLength(1);
  expect(feed.entries[0].packages).toEqual(["@app/cli", "@app/core"]);
  expect(feed.entries[0].attribution.contributors).toEqual(["Ada"]);
  expect(await read("titles.txt")).toBe("Profiles");
  expect(await read("docs/cli.md")).toContain("@app/cli@4.0.1");
  expect(await read("docs/sdk.md")).not.toContain("Use the new flag.");
  expect(await read("notes.md")).not.toContain("Ada");
  expect(await read("packages/core/CHANGELOG.md")).toContain("Use the new flag.");
});

it("checks selected files but never consumes a malformed entry in a full release", async () => {
  await put(".changeset/bad.md", Change + "\n## Mystery\n\n### Other\n\nDetails.\n");
  await check({ cwd, files: [".changeset/profiles.md"] });
  for (const action of [preview, version]) {
    await expect(action({ cwd })).rejects.toThrow("bad.md:");
  }
  expect(await read(".changeset/profiles.md")).toBe(Change);
  expect(JSON.parse(await read("packages/core/package.json")).version).toBe("1.2.0");
});

it.each(["../outside.md", "package.json", ".changeset/config.json", "/tmp/out.md"])(
  "rejects unsafe destinations before writing %s",
  async (file) => {
    await put(
      "changepress.config.mjs",
      `export default {outputs:[{type:'markdown',path:'${file}'}]}`,
    );
    await expect(version({ cwd, offline: true })).rejects.toThrow("Invalid output path");
    expect(await read(".changeset/profiles.md")).toBe(Change);
  },
);

it("rejects conflicting output paths before versioning", async () => {
  await put(
    "changepress.config.mjs",
    `export default {outputs:[{type:'changelog',path:'CHANGELOG.md'}]}`,
  );
  await expect(version({ cwd, offline: true })).rejects.toThrow("Multiple outputs");
  expect(await read(".changeset/profiles.md")).toBe(Change);
});

it("initializes a single package and preserves its existing files", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "changepress-single-"));
  try {
    await writeFile(path.join(dir, "package.json"), '{"name":"single","version":"0.1.0"}');
    await init(dir);
    await writeFile(
      path.join(dir, ".changeset", "plain.md"),
      "---\nsingle: patch\n---\n\nA simple fix.",
    );
    expect(await init(dir)).toEqual([]);
    await version({ cwd: dir, offline: true });
    expect(await readFile(path.join(dir, "CHANGELOG.md"), "utf8")).toContain(
      "# single\n\n## 0.1.1",
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it("does not consume changesets when group-only outputs miss a releasing package", async () => {
  await put(
    "changepress.config.mjs",
    `export default {
    groups:{sdk:{packages:["@app/core"]}},outputs:[{type:"markdown",group:"sdk"}]
  }`,
  );
  for (const action of [preview, dryRun, version]) {
    await expect(action({ cwd, offline: true })).rejects.toThrow(
      "No release output configured for @app/cli",
    );
  }
  expect(await preview({ cwd, offline: true, group: "sdk" })).toHaveLength(1);
  expect(await read(".changeset/profiles.md")).toBe(Change);
});

it("rejects outputs that would need the same path to be a file and a directory", async () => {
  // Both destinations start absent. The first file prevents the second one's parent being created.
  await put(
    "changepress.config.mjs",
    `export default {
    outputs:[{type:"markdown",path:"draft.md"},{type:"github",path:"draft.md/notes.md"}]
  }`,
  );
  const manifest = await read("packages/core/package.json");
  for (const action of [dryRun, version]) {
    await expect(action({ cwd, offline: true })).rejects.toThrow("also used as a directory");
  }
  expect(await read("packages/core/package.json")).toEqual(manifest);
  expect(await read(".changeset/profiles.md")).toEqual(Change);
  await expect(read("draft.md")).rejects.toMatchObject({ code: "ENOENT" });
});

it("reports exact manifest, changelog and note edits without changing the workspace", async () => {
  const history = "# Core\n\n## 1.2.0\n\nInitial release.\n";
  await put("packages/core/CHANGELOG.md", history);
  const root = JSON.parse(await read("package.json"));
  root.devDependencies = { "@app/core": "1.2.0" };
  await put("package.json", JSON.stringify(root));
  const options = { cwd, offline: true };
  const writes = await dryRun(options);
  expect(writes).toHaveLength(8);
  expect(writes).toContainEqual({ path: ".changeset/profiles.md", before: Change, after: null });
  expect(writes).toContainEqual({
    path: "packages/core/CHANGELOG.md",
    before: history,
    after: expect.stringContaining("## 1.3.0"),
  });
  expect(writes).toContainEqual({
    path: "package.json",
    before: JSON.stringify(root),
    after: expect.stringContaining('"@app/core":"1.3.0"'),
  });
  async function assertContents(side: "before" | "after") {
    for (const write of writes) {
      if (write[side] === null) {
        await expect(read(write.path)).rejects.toMatchObject({ code: "ENOENT" });
      } else {
        expect(await read(write.path)).toBe(write[side]);
      }
    }
  }
  await assertContents("before");
  await version(options);
  await assertContents("after");
  expect(await dryRun(options)).toEqual([]);
});

it("does not announce compatible dependencies Changesets leaves untouched", async () => {
  await put(".changeset/config.json", JSON.stringify({ updateInternalDependencies: "minor" }));
  await put(".changeset/profiles.md", Change.replace("minor", "patch"));
  const cli = JSON.parse(await read("packages/cli/package.json"));
  cli.dependencies["@app/core"] = "^1.2.0";
  await put("packages/cli/package.json", JSON.stringify(cli));
  const options = { cwd, offline: true };
  const releases = await plan(options);
  expect(releases.find((pkg) => pkg.name === "@app/cli")?.dependencies).toEqual({});
  expect(releases.find((pkg) => pkg.name === "@app/tools")?.dependencies).toEqual({
    "@app/core": "1.2.1",
  });
  await version(options);
  expect(await read("packages/cli/CHANGELOG.md")).not.toContain("### Dependencies");
  expect(JSON.parse(await read("packages/cli/package.json")).dependencies["@app/core"]).toBe(
    "^1.2.0",
  );
});

it("isolates custom renderer mutations from later outputs", async () => {
  await put(
    "changepress.config.mjs",
    `export default {outputs:[
    {type:"custom",path:"custom.txt",render(release) {
      release.categories.length = 0;
      release.packages[0].changesetIds.pop();
      release.entries[0].attribution.contributors.length = 0;
      return "ok";
    }},
    {type:"changelog"}
  ]}`,
  );
  await version({ cwd, offline: true });
  for (const pkg of ["core", "cli"]) {
    const text = await read(`packages/${pkg}/CHANGELOG.md`);
    expect(text).toContain("Switch profiles.");
    expect(text).toContain("@Ada");
  }
});

it.each([".changeset/profiles.md", "packages/core/package.json", "packages/idle/package.json"])(
  "preserves edits made to %s while rendering",
  async (file) => {
    await mkdir(path.join(cwd, "packages/idle"));
    await put("packages/idle/package.json", '{"name":"idle","version":"1.0.0"}');
    const original = await read(file);
    await put(
      "changepress.config.mjs",
      `
      import { appendFile } from "node:fs/promises";
      export default {outputs:[{type:"custom",path:"notes.md",async render() {
        await appendFile(${JSON.stringify(path.join(cwd, file))}, "\\n");
        return "Rendered";
      }}]}`,
    );
    await expect(version({ cwd, offline: true })).rejects.toThrow(`${file} changed`);
    expect(await read(file)).toBe(original + "\n");
    await expect(read("notes.md")).rejects.toMatchObject({ code: "ENOENT" });
    expect(JSON.parse(await read("packages/core/package.json")).version).toBe("1.2.0");
    expect((await read(".changeset/profiles.md")).trim()).toBe(Change.trim());
  },
);

it("rejects a stale changeset before applying any planned writes", async () => {
  await put("changepress.config.ts", "export default { history: true }");
  await put(".changeset/another.md", Change);
  const writes = await dryRun({ cwd, offline: true });
  const last = writes.at(-1)!;
  expect(last.after).toBeNull();
  await put(last.path, "Edited");
  await expect(apply({ root: cwd, writes, outputs: [] })).rejects.toThrow("changed");
  for (const write of writes.slice(0, -1)) {
    if (write.before === null) {
      await expect(read(write.path)).rejects.toMatchObject({ code: "ENOENT" });
    } else {
      expect(await read(write.path)).toBe(write.before);
    }
  }
  expect(await read(last.path)).toBe("Edited");
});

it("skips required lookups for unrelated notes and outputs with credits disabled", async () => {
  await put(
    "changepress.config.mjs",
    `export default {
    attribution: {required: true}, outputs: [{type:"github", attribution:false}]
  }`,
  );
  const tools = await preview({ cwd, package: "@app/tools" });
  expect(tools[0]?.content).toContain("@app/core@1.3.0");
  const pending = await preview({ cwd });
  expect(pending[0]?.content).not.toContain("Ada");
});

it("reports workspace shorthand dependencies even when their range stays symbolic", async () => {
  const tools = JSON.parse(await read("packages/tools/package.json"));
  tools.dependencies["@app/core"] = "workspace:*";
  await put("packages/tools/package.json", JSON.stringify(tools));
  const options = { cwd, offline: true };
  const releases = await plan(options);
  expect(releases.find((pkg) => pkg.name === "@app/tools")?.dependencies).toEqual({
    "@app/core": "1.3.0",
  });
  await version(options);
  expect(await read("packages/tools/CHANGELOG.md")).toContain("Updated `@app/core@1.3.0`");
  expect(JSON.parse(await read("packages/tools/package.json")).dependencies["@app/core"]).toBe(
    "workspace:*",
  );
});

it("keeps group identity consistent across outputs without coupling package versions", async () => {
  await put(
    "changepress.config.mjs",
    `export default {
    groups: {
      cli: {title:"CLI", packages:["@app/*"], release:{strategy:"package",package:"@app/cli"}},
      sdk: {title:"SDK", packages:["@app/core"], release:{strategy:"custom",id:"Winter 2026"}}
    },
    outputs:[
      {type:"changelog"},
      {type:"markdown",scope:"group",path:"docs/{group}/{version}.md"},
      {type:"json",group:"cli",path:"docs/cli/{id}.json",packages:["@app/core"]},
      {type:"custom",group:"cli",path:"cli.txt",render:r => [r.group,r.version,r.id,r.date].join("|")}
    ]
  }`,
  );
  const options = { cwd, offline: true };
  const summary = JSON.parse(
    (await preview({ ...options, group: "cli", format: "json" }))[0]!.content,
  );
  expect(summary.version).toBe("4.0.1");
  expect(summary.id).toMatch(/^\d{4}-\d{2}-\d{2}-[a-f0-9]{8}$/);
  expect((await preview({ ...options, group: "sdk" }))[0]!.content).toContain("# SDK Winter 2026");
  const pending = await preview(options);
  const writes = await dryRun(options);
  await version(options);
  for (const { path: file, content } of pending) {
    expect(await read(file)).toContain(content);
  }
  for (const write of writes) {
    if (write.after !== null) {
      expect(await read(write.path)).toBe(write.after);
    }
  }
  expect(await read("docs/cli/4.0.1.md")).toContain("@app/core@1.3.0");
  expect(await read("docs/sdk/Winter 2026.md")).toContain("@app/core@1.3.0");
  const filtered = JSON.parse(await read(`docs/cli/${summary.id}.json`));
  expect(filtered.version).toBe(summary.version);
  expect(filtered.packages).toMatchObject([{ name: "@app/core" }]);
  expect(await read("cli.txt")).toBe(`cli|4.0.1|${summary.id}|${summary.date}`);
});

it("uses a dated digest when only a non-lead group member releases", async () => {
  await put(".changeset/profiles.md", Change.replace('"@app/core": minor\n', ""));
  await put(
    "changepress.config.mjs",
    `export default {
    groups:{sdk:{packages:["@app/*"],release:{strategy:"package",package:"@app/core"}}},
    outputs:[{type:"json",group:"sdk"}]
  }`,
  );
  const [output] = await preview({ cwd, offline: true });
  const release = JSON.parse(output!.content);
  expect(release.version).toEqual(release.id);
  expect(release.version).toMatch(/^\d{4}-\d{2}-\d{2}-[a-f0-9]{8}$/);
  expect(release.packages).toHaveLength(1);
});

it("groups overlapping products once, keeps distinct sources, dependencies and collective credits", async () => {
  await put(".changeset/duplicate.md", Change);
  await put(".changeset/cli.md", '---\n"@app/cli": patch\n---\n\nFix the CLI.');
  await put(
    "changepress.config.mjs",
    `export default {
    groups:{
      sdk:{title:"SDK",packages:["@app/core"]},
      cli:{title:"CLI",packages:["@app/core","@app/cli"]}
    },
    attribution:{repository:"demo/project"},
    outputs:[{type:"github",groupBy:"product",compare:true,attribution:"collective"}]
  }`,
  );
  const options = { cwd, offline: true };
  const [output] = await preview(options);
  const text = output!.content;
  expect(text).toContain("### SDK + CLI\n\n#### New Features");
  expect(text.match(/Switch profiles\./g)).toHaveLength(2);
  expect(text).toContain("### CLI\n\n#### Improvements\n\n- Fix the CLI.");
  expect(text).toContain("### Other packages\n\n#### Dependencies\n\n- `@app/tools@1.2.1`");
  expect(text.match(/\[@Ada\]/g)).toHaveLength(1);
  expect(text.match(/github.com\/demo\/project\/compare\//g)).toHaveLength(3);
  expect(text).toContain("%40app%2Fcli%404.0.0...%40app%2Fcli%404.0.1");
  await version(options);
  expect(await read("release.md")).toBe(text);
});

it("filters packages and categories before rendering, including generated sections and attribution", async () => {
  await put(
    ".changeset/bug.md",
    Change.replace("New Features", "Bug Fixes")
      .replace("Ada", "Jo")
      .replace("Profiles", "Recovery"),
  );
  await put(
    "changepress.config.mjs",
    `export default {
    attribution:{repository:"demo/project"},
    outputs:[
      {type:"changelog"},
      {type:"json",packages:["@app/*","!@app/cli"],categories:["New Features"]},
      {type:"github",packages:["@app/cli"],categories:["Bug Fixes"],compare:"{package}/v{version}"},
      {type:"markdown",path:"empty.md",categories:["Performance"]},
      {type:"markdown",path:"deps.md",categories:["Dependencies"]}
    ]
  }`,
  );
  const rendered = await preview({ cwd, offline: true });
  const files = new Map(rendered.map((file) => [file.path, file.content]));
  expect(files.has("empty.md")).toBe(false);
  const data = JSON.parse(files.get("release.json")!);
  expect(data.categories).toEqual(["New Features"]);
  expect(data.packages).toMatchObject([{ name: "@app/core", changesetIds: ["profiles"] }]);
  expect(data.entries).toMatchObject([
    { title: "Profiles", packages: ["@app/core"], attribution: { contributors: ["Ada"] } },
  ]);
  const github = files.get("release.md")!;
  expect(github).toContain("Recovery");
  expect(github).toContain("[@Jo]");
  expect(github).toContain("%40app%2Fcli%2Fv4.0.1");
  expect(github).not.toMatch(/Profiles|@Ada|@app\/core|Dependencies/);
  expect(files.get("deps.md")).toContain("### Dependencies");
  expect(files.get("deps.md")).not.toMatch(/Recovery|Profiles|Maintenance|Contributors/);
});

it("stops a release if every output filters out an entry for one affected package", async () => {
  const content = Change + "\n## Security\n\n### Permissions\n\nCheck access.\n";
  await put(".changeset/profiles.md", content);
  await put(
    "changepress.config.mjs",
    `export default {outputs:[
    {type:"markdown",categories:["New Features","Dependencies"]},
    {type:"changelog",packages:["@app/core"]}
  ]}`,
  );
  for (const action of [preview, dryRun, version]) {
    await expect(action({ cwd, offline: true })).rejects.toThrow(
      /profiles.md.*Security.*@app\/cli/,
    );
  }
  expect(await read(".changeset/profiles.md")).toBe(content);
  expect(JSON.parse(await read("packages/core/package.json")).version).toBe("1.2.0");
});

it("keeps migration guidance in abbreviated JSON and GitHub notes", async () => {
  await put(
    ".changeset/profiles.md",
    Change + "\n### Config\n\nReplace JSON.\n\n#### Migration\n\nRun the converter.\n",
  );
  await put(
    "changepress.config.mjs",
    `export default {outputs:[
    {type:"json",detail:"compact"},{type:"github",detail:"standard"}
  ]}`,
  );
  const [feed, github] = await preview({ cwd, offline: true });
  const { entries } = JSON.parse(feed!.content);
  expect(entries[0].summary).toBeUndefined();
  expect(entries[0].details).toBeUndefined();
  expect(entries[1]).toMatchObject({
    critical: true,
    summary: "Replace JSON.",
    details: expect.stringContaining("Run the converter."),
  });
  expect(github!.content).toContain("Run the converter.");
  expect(github!.content).not.toContain("Use the new flag.");
});

it("renders docs and MDX templates with quoted metadata and literal Markdown examples", async () => {
  await put(
    ".changeset/profiles.md",
    Change +
      '\nVisit <https://example.com> and [guide](<docs/my guide.md> "Use [name](<path with spaces>)").\n\nWrite {name} and <Widget />. Keep `{code}`.\n\n```js\nconst x = {a: 1}\n```\n\n' +
      String.raw`Show \<T>, &lt;Widget>, \{name} and \\{path}.`,
  );
  await put(
    "changepress.config.mjs",
    `export default {
    groups:{sdk:{title:'SDK: "Core"',packages:["@app/*"],release:{strategy:"custom",id:"Winter"}}},
    outputs:[
      {type:"mdx",group:"sdk",path:"{group}/{version}.mdx",template:"<Layout>\\n\\n{{content}}\\n\\n</Layout>",frontmatter:{product:"{{group}}",draft:false,weight:2}},
      {type:"markdown",scope:"package",template:"docs",path:"{packageDir}/page.md",frontmatter:{slug:"{{package}}/{{version}}"}},
      {type:"markdown",template:"# Release {{date}}\\n\\n{{content}}\\n\\nThanks!"}
    ]
  }`,
  );
  const options = { cwd, offline: true };
  const mdx = (await preview({ ...options, format: "mdx", group: "sdk" }))[0]!;
  expect(mdx.path).toBe("sdk/release.mdx");
  expect(mdx.content).toMatch(/^---\ntitle: /);
  await version(options);
  const page = await read("sdk/Winter.mdx");
  expect(page).toContain(String.raw`title: "SDK: \"Core\" Winter"`);
  expect(page).toContain('product: "sdk"\ndraft: false\nweight: 2');
  expect(page).toContain("<Layout>\n\n### New Features");
  expect(page).toContain("Write &#123;name} and &lt;Widget />. Keep `{code}`.");
  expect(page).toContain(String.raw`Show &lt;T>, &lt;Widget>, &#123;name} and \\&#123;path}.`);
  expect(page).toContain("[https://example.com](https://example.com)");
  expect(page).toContain("[guide](<docs/my guide.md> ");
  expect(page).toContain("const x = {a: 1}");
  expect(await read("packages/core/page.md")).toContain('slug: "@app/core/1.3.0"');
  expect(await read("release.md")).toMatch(/^# Release \d{4}-\d{2}-\d{2}\n\n[\s\S]*Thanks!\n$/);
});

it.each([
  [
    {
      groups: {
        sdk: { packages: ["@app/core"], release: { strategy: "package", package: "@app/cli" } },
      },
    },
    "Lead package",
  ],
  [
    { groups: { sdk: { packages: ["@app/core"], release: { strategy: "custom", id: "../bad" } } } },
    "Invalid custom",
  ],
  [{ outputs: [{ type: "markdown", categories: ["Enhancments"] }] }, "Unknown output category"],
  [{ outputs: [{ type: "json", packages: ["@bad/*"] }] }, "matches no workspace"],
  [{ outputs: [{ type: "github", compare: "v1" }] }, "require {version}"],
  [{ outputs: [{ type: "markdown", template: "{{title}}" }] }, "exactly once"],
  [{ outputs: [{ type: "mdx", template: "{{content}} {{content}}" }] }, "exactly once"],
  [{ outputs: [{ type: "mdx", frontmatter: { foo: "{{group}}" } }] }, "unavailable template field"],
  [{ outputs: [{ type: "json", frontmatter: true }] }, "only with Markdown"],
  [{ outputs: [{ type: "changelog", groupBy: "product" }] }, "requires configured groups"],
] as const)("validates output configuration before consuming notes %j", async (config, message) => {
  await put("changepress.config.mjs", "export default " + JSON.stringify(config));
  await expect(check({ cwd })).rejects.toThrow(message);
  expect(await read(".changeset/profiles.md")).toBe(Change);
});

it("uses the date as a label and a distinct file ID for two releases on the same day", async () => {
  await put(
    "changepress.config.mjs",
    `export default {
    groups:{tools:{packages:["@app/*"], release:{strategy:"date"}}},
    outputs:[{type:"json",group:"tools",path:"archive/{group}/{date}/{id}.json"}]
  }`,
  );
  const options = { cwd, offline: true };
  const [first] = await version(options);
  const start = JSON.parse(first!.content);
  expect(start.version).toEqual(start.date);
  expect(first!.path).toBe(`archive/tools/${start.date}/${start.id}.json`);
  await put(".changeset/more.md", Change);
  const [next] = await version(options);
  expect(JSON.parse(next!.content).id).not.toBe(start.id);
  expect(await read(first!.path)).toBe(first!.content);
});

it("renders per-source overrides, issue links and thanks without sharing credits with other products", async () => {
  await put(
    ".changeset/profiles.md",
    Change.replace(
      "  contributors: [Ada]",
      `  attribution:
    automatic: false
    contributors: [Jo, "@jo", Skip, "build[bot]"]
    pr: 41
  issues: [12, 12, 13]
  thanks:
    - user: Pat
      reason: Reported the bug
    - user: Skip
      reason: Excluded maintainer`,
    ) + "\n### Another\n\nMore notes.",
  );
  await put(
    "changepress.config.mjs",
    `export default {
    attribution:{required:true,repository:"acme/app",maintainers:["skip"],includeMaintainers:false},
    outputs:[
      {type:"github",attribution:"github"},
      {type:"changelog"},
      {type:"markdown",path:"minimal.md",attribution:"minimal"},
      {type:"json"},
      {type:"json",path:"minimal.json",attribution:"minimal"}
    ]
  }`,
  );
  await check({ cwd });
  await version({ cwd, offline: true });
  const notes = await read("release.md");
  expect(notes).toContain(
    "by [@Jo](https://github.com/Jo) in [#41](https://github.com/acme/app/pull/41)",
  );
  expect(notes.match(/Reported the bug/g)).toHaveLength(1);
  expect(notes).not.toMatch(/Skip|build\[bot\]/);
  expect(notes.match(/issues\/12\)/g)).toHaveLength(2);
  expect(await read("packages/core/CHANGELOG.md")).toContain("### Special Thanks");
  expect(await read("packages/tools/CHANGELOG.md")).not.toContain("Pat");
  const minimal = await read("minimal.md");
  expect(minimal).toContain("issues/13");
  expect(minimal).not.toMatch(/Jo|Pat|Contributors/);
  expect(await read("minimal.json")).not.toMatch(/Jo|Pat|contributors": \[\s*"/);
  expect(JSON.parse(await read("release.json")).entries[0].attribution).toMatchObject({
    people: [{ login: "Jo", role: "manual" }],
    pr: 41,
    issues: [12, 13],
    thanks: [{ user: "Pat", reason: "Reported the bug" }],
  });
});

it.each([
  "issues: [0]",
  "attribution: { automtic: false }",
  "thanks: [{ user: Sam }]",
  "contributors: [bad/name]",
])("rejects invalid attribution before versioning %s", async (metadata) => {
  const note = Change.replace("contributors: [Ada]", metadata);
  await put(".changeset/profiles.md", note);
  for (const action of [check, version]) {
    await expect(action({ cwd, offline: true })).rejects.toThrow(
      /profiles.md: Invalid attribution/,
    );
  }
  expect(await read(".changeset/profiles.md")).toBe(note);
});

it("records full releases and queries the groups and credits as they were at release time", async () => {
  const options = { cwd, offline: true };
  const file = "docs/releases.json";
  await put(
    "changepress.config.ts",
    `export default {
    history: {path:"${file}"}, attribution:{provider:"manual"},
    groups: {
      sdk: {title:"Developer Kit",packages:["@app/core"],release:{strategy:"package",package:"@app/core"}},
      app: {packages:["@app/core","@app/cli"]}
    },
    outputs:[{type:"json", detail:"compact", attribution:false}]
  }`,
  );
  await put(".changeset/profiles.md", Change + "\n### Import\n\nBring your settings.\n");
  await put(
    ".changeset/other.md",
    Change.replace("Ada", "Bob").replace('"@app/core": minor\n', ""),
  );
  expect(await history(options)).toEqual([]);
  const incoming = (await preview(options)).find((output) => output.path === file)!.content;
  expect((await dryRun(options)).find((write) => write.path === file)?.after).toBe(incoming);
  await expect(read(file)).rejects.toMatchObject({ code: "ENOENT" });
  await version(options);
  expect(await read(file)).toBe(incoming);
  const first = (await history(options))[0]!;
  const sources = first.entries.map((entry) => entry.changesetId);
  expect(sources).toEqual(["other", "profiles", "profiles"]);
  expect((await history({ cwd, package: "@app/tools" }))[0]?.packages[0]?.dependencies).toEqual({
    "@app/core": "1.3.0",
  });
  expect(await contributors({ cwd, group: "app" })).toMatchObject([
    { login: "Ada", changesets: 1, releases: 1 },
    { login: "Bob", changesets: 1, releases: 1 },
  ]);
  await put(".changeset/cli.md", '---\n"@app/cli": patch\n---\n\nFix CLI startup.');
  await version(options);
  await put(".changeset/profiles.md", Change.replace("Ada", "ada"));
  const pending = (await dryRun(options)).find((write) => write.path === file)!;
  expect(pending.before).toBe(await read(file));
  await version(options);
  expect(await read(file)).toBe(pending.after);
  expect(await dryRun(options)).toEqual([]);
  await put(
    "changepress.config.ts",
    `export default {history:{path:"${file}"}, attribution:false}`,
  );
  await put(".changeset/broken.md", "unfinished");
  const [latest, cutoff, older] = await history(options);
  expect(older).toEqual(first);
  const recent = await history({ cwd, group: "sdk", since: cutoff!.id });
  expect(recent).toMatchObject([{ id: latest!.id }]);
  const [sdk] = await history({ cwd, group: "sdk", release: "1.3.0" });
  expect(sdk).toMatchObject({ id: first.id, title: "Developer Kit", version: "1.3.0" });
  expect(sdk!.entries.map((entry) => entry.packages)).toEqual([["@app/core"], ["@app/core"]]);
  const notes = renderMarkdown(sdk!, { packages: true, detail: "full", attribution: "collective" });
  expect(notes).toContain("Use the new flag.");
  expect(notes).not.toContain("Bob");
  const filtered = await history({ cwd, author: "@ADA", since: first.id });
  expect(filtered.map((item) => item.entries.length)).toEqual([1, 2]);
  const ids = filtered[1]!.packages.map((pkg) => pkg.changesetIds);
  expect(ids).toEqual([["profiles"], ["profiles"]]);
  expect(await contributors({ cwd, package: "@app/core", since: "1.3.0" })).toEqual([
    { login: "ada", changesets: 2, releases: 2, firstRelease: first.id, lastRelease: latest!.id },
  ]);
  expect(await contributors({ cwd, since: "1.4.0" })).toMatchObject([
    { changesets: 1, releases: 1 },
  ]);
});

it("refuses to replace corrupt, unsupported or duplicate history before consuming notes", async () => {
  await put("changepress.config.ts", "export default {history:{attribution:false}}");
  const options = { cwd, offline: true };
  const file = "releases.json";
  const record = (await preview(options)).find((item) => item.path === file)!;
  expect(record.content).not.toContain("Ada");
  for (const data of [
    "{",
    '{"schemaVersion":2,"releases":[]}',
    '{"schemaVersion":1,"releases":[{}]}',
    record.content,
  ]) {
    await put(file, data);
    await expect(version(options)).rejects.toThrow(/Invalid release history|Already recorded/);
    expect(await read(file)).toBe(data);
    expect(await read(".changeset/profiles.md")).toBe(Change);
    expect(JSON.parse(await read("packages/core/package.json")).version).toBe("1.2.0");
  }
});

it("checks the archive destination against other outputs and keeps coverage checks active", async () => {
  await put(
    "changepress.config.ts",
    'export default {history:true,outputs:[{type:"json",path:"releases.json"}]}',
  );
  await expect(dryRun({ cwd, offline: true })).rejects.toThrow("Multiple outputs");
  await put(
    "changepress.config.ts",
    'export default {history:true,outputs:[{type:"json",packages:["@app/core"]}]}',
  );
  await expect(dryRun({ cwd, offline: true })).rejects.toThrow("No release output");
});
