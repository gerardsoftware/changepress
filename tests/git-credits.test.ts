import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeAll, expect, it } from "vitest";

import { readGitCredits } from "../src/git-credits";

let root: string;
let original: string;
const git = (...args: Array<string>) =>
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.org", ...args], {
    cwd: root,
    encoding: "utf8",
  });

beforeAll(() => {
  root = mkdtempSync(path.join(tmpdir(), "changepress-git-"));
  git("init", "-q", "--template=");
  git("config", "log.follow", "true");
  mkdirSync(path.join(root, ".changeset"));
  const put = (file: string, body: string) =>
    writeFileSync(path.join(root, ".changeset", file + ".md"), body);
  const note = "---\nexample: patch\n---\n\n## Bug Fixes\n\n### Form validation\n\n";
  put("feature[1]", note + "Fix the login page.");
  git("add", ".changeset");
  git(
    "commit",
    "--no-gpg-sign",
    "--author=Someone <123+Ada@users.noreply.github.com>",
    "-qm",
    "Initial change\n\nCo-authored-by: @Jo <jo@example.org>\nCo-authored-by: Sam Lee <sam@example.org>\nCo-authored-by: bot <27+ci[bot]@users.noreply.github.com>\nCo-authored-by: private@example.org <private@example.org>",
  );
  original = git("rev-parse", "HEAD").trim();
  put("feature[1]", note + "Fix the login page and redirects.");
  put("feature1", note + "Fix the upload form.");
  put("copy", note + "Fix the login page.");
  git("add", ".changeset");
  git("commit", "--no-gpg-sign", "--author=Pat Smith <pat@example.org>", "-qm", "Edit notes");
  mkdirSync(path.join(root, ".changeset/pre"));
  git("mv", ".changeset/copy.md", ".changeset/pre/copy.md");
  git("commit", "--no-gpg-sign", "-qm", "Release a beta");
  put("pending", "Uncommitted");
  return () => rmSync(root, { recursive: true, force: true });
});

it("uses the original commit for each literal path and separates display names from handles", async () => {
  const credits = await readGitCredits(root, ["feature[1]", "feature1", "pre/copy", "pending"]);
  expect(credits.get("feature[1]")).toMatchObject({
    commit: original,
    author: "Ada",
    coauthors: [{ login: "Jo" }, { name: "Sam Lee" }, { login: "ci[bot]" }],
  });
  expect(credits.get("feature1")?.authorName).toBe("Pat Smith");
  expect(credits.get("feature1")?.author).toBeUndefined();
  expect(credits.get("pre/copy")?.commit).toBe(git("rev-parse", "HEAD^").trim());
  expect(credits.has("pending")).toBe(false);
  expect(JSON.stringify([...credits])).not.toContain("@");
});

it("does not miscredit a shallow boundary or deepen the checkout", async () => {
  const shallow = path.join(root, "shallow");
  git("clone", "-q", "--no-local", "--depth=1", root, shallow);
  expect((await readGitCredits(shallow, ["feature[1]"])).size).toBe(0);
  expect(git("-C", shallow, "rev-list", "--count", "HEAD").trim()).toBe("1");
});
