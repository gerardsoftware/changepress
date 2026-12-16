import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { promisify } from "node:util";

const run = promisify(execFile);
const Format = "%H%x00%P%x00%an%x00%ae%x00%(trailers:key=Co-authored-by,valueonly,unfold)";

export interface GitCredit {
  commit: string;
  author?: string;
  authorName?: string;
  coauthors: Array<{ key: string; login?: string; name?: string }>;
}

// Match commit identities locally without retaining addresses in credits or caches.
export function actorKey(email: string) {
  return createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
}

// Never infer a login from an ordinary email address or expose the address in release data.
function identity(name: string, email: string) {
  const login =
    /^(?:\d+\+)?([\w-]+(?:\[bot\])?)@users\.noreply\.github\.com$/i.exec(email)?.[1] ??
    /^@([\w-]+(?:\[bot\])?)$/i.exec(name)?.[1];
  if (login) {
    return { login };
  }
  if (name && !/[@<>\p{Cc}]|\[bot\]$/iu.test(name)) {
    return { name };
  }
  return {};
}

export async function readGitCredits(root: string, ids: ReadonlyArray<string>) {
  const credits = new Map<string, GitCredit>();
  if (!ids.length) {
    return credits;
  }
  async function git(...args: Array<string>) {
    try {
      const { stdout } = await run("git", ["--literal-pathspecs", ...args], {
        cwd: root,
        env: { ...process.env, GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "" },
      });
      return stdout;
    } catch {
      return "";
    }
  }
  function addition(file: string, revision: string) {
    return git(
      "log",
      "--no-follow",
      "--no-renames",
      "--diff-filter=A",
      "-1",
      "--no-show-signature",
      `--format=${Format}`,
      revision,
      "--",
      file,
    );
  }
  // A newly written file can reuse the name of a previously consumed note.
  const tracked = await git("ls-tree", "-rz", "--name-only", "HEAD", "--", ".changeset");
  if (!tracked) {
    return credits;
  }
  const paths = new Set(tracked.split("\0"));
  const shallow = (await git("rev-parse", "--is-shallow-repository")).trim() !== "false";
  for (const id of new Set(ids)) {
    const path = `.changeset/${id}.md`;
    if (!paths.has(path)) {
      continue;
    }
    let log = await addition(path, "HEAD");
    if (id.startsWith("pre/")) {
      // Changesets archives notes under the same name. Git's --follow can
      // mistake an unrelated note with similar frontmatter for a copy.
      const parent = log.split("\0")[1]?.split(" ")[0];
      const original = `.changeset/${id.slice(4)}.md`;
      if (parent && (await git("ls-tree", "--name-only", parent, "--", original))) {
        log = await addition(original, parent);
      }
    }
    const [commit, parents, name, email, trailers] = log.split("\0");
    // Git presents a shallow boundary as a root, making every note look newly added.
    if (!commit || (shallow && !parents)) {
      continue;
    }
    const author = identity(name?.trim() ?? "", email?.trim() ?? "");
    const credit: GitCredit = {
      commit,
      author: author.login,
      authorName: author.name,
      coauthors: [],
    };
    for (const line of trailers?.split("\n") ?? []) {
      const match = /^([^<>]+)\s*<([^<>]+)>$/.exec(line.trim());
      if (!match?.[1] || !match[2]) {
        continue;
      }
      const actor = identity(match[1].trim(), match[2].trim());
      if (actor.login || actor.name) {
        credit.coauthors.push({ ...actor, key: actorKey(match[2]) });
      }
    }
    credits.set(id, credit);
  }
  return credits;
}
