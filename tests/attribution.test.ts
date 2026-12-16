import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { NewChangeset } from "@changesets/types";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { getAttributions } from "../src/attribution";
import { githubCredits } from "../src/github";

const Changes: Array<NewChangeset> = [
  { id: "one", releases: [], summary: "First", metadata: { contributors: ["@Ada", "Jo", "skip"] } },
  { id: "two", releases: [], summary: "Second" },
];
const Pending: NewChangeset = { id: "pending", releases: [], summary: "Not committed" };

const Authors = {
  nodes: [
    { user: { login: "committer" } },
    null,
    { user: { login: "coauthor" } },
    { user: { login: "robot[bot]" } },
    { user: null },
  ],
};

function response(merged: boolean, kind = "User", repo = "acme/project") {
  const commit = {
    authors: Authors,
    associatedPullRequests: {
      nodes: [
        {
          number: 42,
          merged,
          mergedAt: merged ? "2026-01-01T12:00:00Z" : null,
          repository: { nameWithOwner: repo },
          author: { kind, login: kind === "Bot" ? "dependabot" : "ada" },
        },
        null,
      ],
    },
  };
  return Response.json({ data: { repository: { c0: commit } } });
}

describe("attribution", () => {
  let root: string;
  const request = vi.fn<typeof fetch>();

  beforeAll(() => {
    root = mkdtempSync(path.join(tmpdir(), "changepress-credits-"));
    const git = (...args: Array<string>) => execFileSync("git", args, { cwd: root });
    git("init", "-q", "--template=");
    mkdirSync(path.join(root, ".changeset"));
    for (const change of Changes) {
      writeFileSync(path.join(root, ".changeset", `${change.id}.md`), change.summary);
    }
    git("add", ".changeset");
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.org",
      "commit",
      "--no-gpg-sign",
      "-qm",
      "add notes\n\nCo-authored-by: Sam Lee <sam@example.org>\nCo-authored-by: Riley K <rk@example.org>",
    );
    writeFileSync(path.join(root, ".changeset/pending.md"), Pending.summary);
    return () => rmSync(root, { recursive: true, force: true });
  });

  beforeEach(() => {
    vi.stubEnv("GITHUB_REPOSITORY", undefined);
    vi.stubEnv("GITHUB_TOKEN", "test-token");
    vi.stubGlobal("fetch", request.mockReset());
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("looks up a shared commit once and keeps manual credits local to each note", async () => {
    request.mockResolvedValueOnce(response(true));
    const credits = await getAttributions(
      root,
      [...Changes, Pending],
      { exclude: ["@Skip"] },
      "git+https://github.com/acme/project.git",
    );
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith(
      "https://api.github.com/graphql",
      expect.objectContaining({ body: expect.stringContaining('"owner":"acme","name":"project"') }),
    );
    expect(credits.get("one")).toMatchObject({
      repository: "acme/project",
      pr: 42,
      contributors: ["ada", "coauthor", "Jo"],
    });
    expect(credits.get("two")?.contributors).toEqual(["ada", "coauthor"]);
    expect(credits.has("pending")).toBe(false);
  });

  it("credits a direct push author and ignores unmerged PRs", async () => {
    request.mockResolvedValueOnce(response(false));
    const credits = await getAttributions(root, Changes, {}, "git@github.com:tools/app.git");
    expect(credits.get("two")).toMatchObject({
      repository: "tools/app",
      contributors: ["committer", "coauthor"],
    });
  });

  it("uses local identities for unlinked GitHub authors in auto mode", async () => {
    const commit = {
      authors: {
        nodes: [
          { user: null },
          { name: "Riley K", email: "rk@example.org", user: { login: "riley" } },
          { name: "Sam Lee", email: "sam@example.org", user: null },
        ],
      },
      associatedPullRequests: null,
    };
    request.mockResolvedValueOnce(Response.json({ data: { repository: { c0: commit } } }));
    const result = await getAttributions(root, Changes, {}, "acme/direct");
    expect(result.get("two")?.people).toEqual([
      { name: "Test", role: "author" },
      { login: "riley", role: "coauthor" },
      { name: "Sam Lee", role: "coauthor" },
    ]);
  });

  it("prefers the configured repository and preserves links for bot PRs", async () => {
    vi.stubEnv("GITHUB_REPOSITORY", "fork/app");
    request.mockResolvedValueOnce(response(true, "Bot", "acme/app"));
    const credits = await getAttributions(root, Changes, { repository: "acme/app" });
    expect(credits.get("two")).toMatchObject({
      repository: "acme/app",
      pr: 42,
      contributors: ["coauthor"],
    });
  });

  it("skips network access offline and supports disabling all credits", async () => {
    const options = { required: true, repository: "acme/app" };
    const offline = await getAttributions(root, Changes, options, undefined, { offline: true });
    expect(offline.get("one")?.contributors).toEqual(["Ada", "Jo", "skip"]);
    expect((await getAttributions(root, Changes, false, "acme/app")).size).toBe(0);
    expect(request).not.toHaveBeenCalled();
  });

  it("credits local Git names offline without making a guessed profile or publishing email", async () => {
    const result = await getAttributions(root, Changes, {}, undefined, { offline: true });
    expect(result.get("two")?.people).toEqual([
      { name: "Test", role: "author" },
      { name: "Sam Lee", role: "coauthor" },
      { name: "Riley K", role: "coauthor" },
    ]);
    expect(result.get("two")?.contributors).toEqual([]);
    expect(JSON.stringify([...result])).not.toContain("example.org");
    expect(request).not.toHaveBeenCalled();
  });

  it("applies exclusions before recognizing new contributors and lets explicit overrides bypass GitHub", async () => {
    request
      .mockResolvedValueOnce(response(true))
      .mockResolvedValueOnce(
        Response.json({ data: { p0: { issueCount: 1, nodes: [{ number: 42 }] } } }),
      );
    const manual = {
      ...Pending,
      metadata: {
        attribution: { automatic: false, contributors: ["Sam", "@sam", "Robot[bot]"], pr: 37 },
      },
    };
    const options = {
      repository: "acme/project",
      cache: false,
      required: true,
      firstTimeContributors: true,
      coauthors: false,
      maintainers: ["@JO"],
      includeMaintainers: false,
    };
    const credits = await getAttributions(root, [...Changes, manual], options);
    expect(credits.get("one")).toMatchObject({
      contributors: ["ada", "skip"],
      firstTimeContributor: "ada",
    });
    expect(credits.get("two")?.people).toEqual([{ role: "author", login: "ada" }]);
    expect(credits.get("pending")).toMatchObject({ contributors: ["Sam"], pr: 37 });
    expect(credits.get("pending")?.commit).toBeUndefined();
    // Required lookups must not block a release for a badge no entry can display.
    request.mockResolvedValueOnce(response(true)).mockResolvedValueOnce(response(true));
    await getAttributions(root, Changes, { ...options, maintainers: ["@Ada"] });
    await getAttributions(root, [{ ...Changes[0]!, metadata: { pr: 99 } }], options);
    expect(request).toHaveBeenCalledTimes(4);
  });

  it("can include bots and exclude maintainers across PRs and manual credits", async () => {
    request.mockResolvedValueOnce(response(true, "Bot"));
    const credits = await getAttributions(root, Changes, {
      repository: "acme/project",
      cache: false,
      excludeBots: false,
      maintainers: ["coauthor", "skip"],
      includeMaintainers: false,
    });
    expect(credits.get("one")?.contributors).toEqual([
      "dependabot[bot]",
      "robot[bot]",
      "Ada",
      "Jo",
    ]);
  });

  it("retains manual contributors when GitHub is unavailable and fails closed when required", async () => {
    vi.stubEnv("GITHUB_REPOSITORY", "owner/app");
    request.mockResolvedValue(new Response(null, { status: 503 }));
    const credits = await getAttributions(root, Changes, {});
    expect(credits.get("one")?.contributors).toEqual(["Ada", "Jo", "skip"]);
    expect(request).toHaveBeenCalledTimes(1);
    await expect(getAttributions(root, Changes, { required: true })).rejects.toThrow("HTTP 503");
    await expect(getAttributions(root, [Pending], { required: true })).rejects.toThrow(
      "pending.md",
    );
    vi.stubEnv("GITHUB_TOKEN", undefined);
    await expect(getAttributions(root, Changes, { required: true })).rejects.toThrow(
      "GITHUB_TOKEN",
    );
  });
});

describe("batched GitHub credits", () => {
  const request = vi.fn<typeof fetch>();
  beforeEach(() => vi.stubGlobal("fetch", request.mockReset()));
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("batches unique commits and checks merged PR history once per PR with an isolated cache", async () => {
    const record = (await response(true).json()).data.repository.c0;
    const commits = ["aaa", "bbb", "aaa"];
    const options = { firstTimeContributors: true, required: true };
    const results = () => Response.json({ data: { repository: { c0: record, c1: record } } });
    request
      .mockResolvedValueOnce(results())
      .mockResolvedValueOnce(
        Response.json({ data: { p0: { issueCount: 1, nodes: [{ number: 42 }] } } }),
      );
    const first = await githubCredits("acme/project", "key-1", commits, options);
    expect(first.get("aaa")?.first).toBe(true);
    expect(first.get("bbb")?.first).toBe(true);
    const variables = (index: number) => {
      const body = request.mock.calls[index]?.[1]?.body;
      expect.assert(typeof body === "string");
      const payload: { variables: Record<string, string> } = JSON.parse(body);
      return Object.values(payload.variables);
    };
    expect(variables(0).sort()).toEqual(["aaa", "acme", "bbb", "project"]);
    expect(variables(1)).toEqual([
      "repo:acme/project is:pr is:merged author:ada merged:<=2026-01-01T12:00:00Z",
    ]);
    request.mockResolvedValueOnce(response(true));
    const mixed = await githubCredits("acme/project", "key-1", ["aaa", "ccc"], options);
    expect(mixed.get("aaa")?.first).toBe(true);
    expect(mixed.get("ccc")?.first).toBe(true);
    expect(request).toHaveBeenCalledTimes(3);
    request
      .mockResolvedValueOnce(results())
      .mockResolvedValueOnce(Response.json({ data: { p0: { issueCount: 0, nodes: [] } } }));
    const unknown = await githubCredits("acme/project", "key-2", commits, options);
    expect(unknown.get("aaa")?.first).toBeUndefined();
    expect(request).toHaveBeenCalledTimes(5);
    record.associatedPullRequests.nodes[0].author = null;
    request.mockResolvedValueOnce(results());
    const fallback = await githubCredits("acme/project", "key-1", ["aaa", "ddd"], options);
    expect(fallback.get("ddd")?.author).toBe("committer");
    expect(fallback.get("ddd")?.first).toBeUndefined();
    expect(request).toHaveBeenCalledTimes(6);
  });

  it("ignores PRs merged into other repositories and fails closed on incomplete GitHub data", async () => {
    request.mockResolvedValueOnce(response(true, "User", "another/repo"));
    const direct = await githubCredits("acme/project", "key-3", ["abc"], {});
    expect(direct.get("abc")?.author).toBe("committer");
    expect(direct.get("abc")?.pr).toBeUndefined();
    request.mockResolvedValueOnce(
      Response.json({ data: { repository: { c0: null } }, errors: [{ message: "missing" }] }),
    );
    await expect(
      githubCredits("acme/project", "key-3", ["abc"], { required: true }),
    ).rejects.toThrow("incomplete");
  });
});
