import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";

import { ci, dryRun, plan, preview, version } from "../src/index";

it.each(["pnpm", "yarn", "npm"])(
  "plans fixed and linked groups, peers and private packages under %s",
  async (manager) => {
    const cwd = await mkdtemp(path.join(tmpdir(), "changepress-workspace-"));
    const put = async (file: string, content: unknown) => {
      await mkdir(path.dirname(path.join(cwd, file)), { recursive: true });
      await writeFile(
        path.join(cwd, file),
        typeof content === "string" ? content : JSON.stringify(content),
      );
    };
    const read = async (name: string) => {
      const manifest: { version: string; peerDependencies?: Record<string, string> } = JSON.parse(
        await readFile(path.join(cwd, `packages/${name}/package.json`), "utf8"),
      );
      return manifest;
    };
    try {
      await put("package.json", {
        name: "test-workspace",
        private: true,
        workspaces: ["packages/*"],
      });
      if (manager === "pnpm") {
        await put("pnpm-workspace.yaml", "packages:\n  - 'packages/*'\n");
      } else if (manager === "yarn") {
        await put("yarn.lock", "# yarn lockfile v1\n");
      } else {
        await put("package-lock.json", { lockfileVersion: 3 });
      }
      await put(".changeset/config.json", {
        changelog: false,
        fixed: [["core", "shared"]],
        linked: [["lib", "tool"]],
        privatePackages: { version: true, tag: false },
      });
      for (const name of ["core", "shared", "lib", "tool", "peer", "internal"]) {
        await put(`packages/${name}/package.json`, {
          name,
          version: name === "tool" ? "2.0.0" : "1.0.0",
          private: name === "internal",
          ...(name === "peer" ? { peerDependencies: { core: "^1.0.0" } } : null),
        });
      }
      await put(
        ".changeset/change.md",
        "---\ncore: major\nlib: minor\ntool: patch\ninternal: patch\n---\n\nA shared change.\n",
      );
      await put("changepress.config.json", { preset: "github", attribution: false });
      const options = { cwd, offline: true };
      const releases = await plan(options);
      expect(Object.fromEntries(releases.map((pkg) => [pkg.name, pkg.version]))).toEqual({
        core: "2.0.0",
        shared: "2.0.0",
        lib: "2.1.0",
        tool: "2.1.0",
        peer: "1.0.1",
        internal: "1.0.1",
      });
      // Workspace discovery differs across managers. Exercise the full release once.
      if (manager !== "pnpm") {
        return;
      }
      const report = await ci(options);
      expect(report.packages).toEqual(releases);
      expect(report.markdown.match(/A shared change/g)).toHaveLength(1);
      expect(report.files).toContainEqual({ action: "create", path: "release.md" });
      expect((await read("core")).version).toBe("1.0.0");
      await version(options);
      expect((await read("peer")).peerDependencies?.core).toBe("^2.0.0");
      expect((await read("internal")).version).toBe("1.0.1");
      expect(await dryRun(options)).toEqual([]);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  },
);

it("passes the resolved path, package and Markdown defaults to a custom renderer", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "changepress-renderer-"));
  const put = (file: string, value: string) => writeFile(path.join(cwd, file), value);
  try {
    await mkdir(path.join(cwd, ".changeset"));
    await put("package.json", '{"name":"example","version":"1.0.0"}');
    await put(".changeset/config.json", '{"changelog":false}');
    await put(
      ".changeset/a.md",
      "---\nexample: patch\n---\n\n## Improvements\n\n### Easier setup\n\nDetailed summary.",
    );
    await put(
      "changepress.config.mjs",
      `export default {outputs:[
      {type:"custom",scope:"package",path:"{channel}/{package}.txt",detail:"compact",render:(_,ctx)=>{
        return [ctx.path,ctx.package,ctx.renderMarkdown()].join("\\n");
      }}
    ]}`,
    );
    const result = await preview({ cwd, offline: true });
    expect(result[0]?.content).toBe(
      "stable/example.txt\nexample\n### Improvements\n\n- **Easier setup**",
    );
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
