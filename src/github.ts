import { createHash } from "node:crypto";

import { Schema } from "effect";

import { actorKey } from "./git-credits";
import type { AttributionConfig } from "./types";

// Connections can contain inaccessible nodes. Preserve the primary author's position.
function nodes<S extends Schema.Top>(item: S) {
  return Schema.NullOr(Schema.Array(Schema.NullOr(item)));
}

const Commit = Schema.Struct({
  associatedPullRequests: Schema.NullOr(
    Schema.Struct({
      nodes: nodes(
        Schema.Struct({
          number: Schema.Number,
          merged: Schema.Boolean,
          mergedAt: Schema.NullOr(Schema.String),
          repository: Schema.Struct({ nameWithOwner: Schema.String }),
          author: Schema.NullOr(Schema.Struct({ kind: Schema.String, login: Schema.String })),
        }),
      ),
    }),
  ),
  authors: Schema.Struct({
    nodes: nodes(
      Schema.Struct({
        email: Schema.optional(Schema.NullOr(Schema.String)),
        user: Schema.NullOr(Schema.Struct({ login: Schema.String })),
      }),
    ),
  }),
});

const Search = Schema.Struct({
  issueCount: Schema.Number,
  nodes: nodes(Schema.Struct({ number: Schema.Number })),
});

const decodeResponse = Schema.decodeUnknownSync(
  Schema.Struct({
    data: Schema.Record(Schema.String, Schema.Unknown),
    errors: Schema.optional(Schema.Array(Schema.Unknown)),
  }),
);

export interface GitHubCredit {
  pr?: number;
  mergedAt?: string;
  author?: string;
  coauthors: Array<{ login: string; key?: string }>;
  first?: boolean;
}

const Cache = new Map<string, { expires: number; value: GitHubCredit }>();

async function query(token: string, query: string, variables: Record<string, string>) {
  const response = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "User-Agent": "changepress",
    },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    throw new Error(`GitHub lookup failed (HTTP ${response.status}).`);
  }
  const { data, errors } = decodeResponse(await response.json());
  if (errors?.length) {
    throw new Error("GitHub returned incomplete attribution.");
  }
  return data;
}

async function lookup(token: string, repository: string, commits: Array<string>) {
  const [owner, name] = repository.split("/");
  if (!owner || !name) {
    throw new Error("Expected a GitHub repository in owner/repo format.");
  }
  const variables: Record<string, string> = { owner, name };
  const fields = commits.map((oid, i) => {
    variables[`oid${i}`] = oid;
    return `c${i}: object(oid: $oid${i}) {
      ... on Commit {
        associatedPullRequests(first: 10) {
          nodes { number merged mergedAt repository { nameWithOwner } author { kind: __typename login } }
        }
        authors(first: 100) { nodes { email user { login } } }
      }
    }`;
  });
  const args = commits.map((_, i) => `$oid${i}: GitObjectID!`);
  const data = await query(
    token,
    `query Changesets($owner: String!, $name: String!, ${args.join(", ")}) {
    repository(owner: $owner, name: $name) { ${fields.join("\n")} }
  }`,
    variables,
  );
  return Schema.decodeUnknownSync(Schema.Record(Schema.String, Schema.NullOr(Commit)))(
    data.repository,
  );
}

// Require positive evidence: the PR itself must be the only merge through that instant.
// An empty index or inaccessible history must never turn into a first-time badge.
async function firstMerges(token: string, repository: string, candidates: Array<GitHubCredit>) {
  const variables: Record<string, string> = {};
  const fields = candidates.map(({ author, mergedAt }, i) => {
    variables[`q${i}`] = `repo:${repository} is:pr is:merged author:${author} merged:<=${mergedAt}`;
    return `p${i}: search(type: ISSUE, query: $q${i}, first: 1) {
      issueCount nodes { ... on PullRequest { number } }
    }`;
  });
  const args = candidates.map((_, i) => `$q${i}: String!`);
  const data = await query(
    token,
    `query FirstMerges(${args.join(", ")}) { ${fields.join("\n")} }`,
    variables,
  );
  for (const [i, candidate] of candidates.entries()) {
    const { issueCount, nodes } = Schema.decodeUnknownSync(Search)(data[`p${i}`]);
    if (issueCount > 1) {
      candidate.first = false;
    } else if (issueCount === 1 && nodes?.[0]?.number === candidate.pr) {
      candidate.first = true;
    }
  }
}

export async function githubCredits(
  repository: string,
  token: string,
  commits: Array<string>,
  options: AttributionConfig,
  canRecognize: (oid: string, pr: number, author: string) => boolean = () => true,
) {
  const results = new Map<string, GitHubCredit>();
  // Cache successful, merged PRs briefly in this process. Unmerged results can change at any time.
  const prefix = createHash("sha256").update(token).digest("hex") + ":" + repository + ":";
  const missing: Array<string> = [];
  for (const oid of new Set(commits)) {
    const hit = options.cache !== false && Cache.get(prefix + oid);
    if (hit && hit.expires > Date.now()) {
      results.set(oid, hit.value);
    } else {
      missing.push(oid);
    }
  }
  for (let offset = 0; offset < missing.length; offset += 20) {
    const batch = missing.slice(offset, offset + 20);
    try {
      const records = await lookup(token, repository, batch);
      for (const [i, oid] of batch.entries()) {
        const commit = records[`c${i}`];
        if (!commit) {
          if (options.required) {
            throw new Error(`GitHub could not find commit ${oid} in ${repository}.`);
          }
          continue;
        }
        const pr = commit.associatedPullRequests?.nodes?.find(
          (pull) =>
            pull?.merged &&
            pull.repository.nameWithOwner.toLowerCase() === repository.toLowerCase(),
        );
        const [first, ...others] = commit.authors.nodes ?? [];
        let author = pr?.author?.login ?? first?.user?.login;
        if (pr?.author?.kind === "Bot" && author && !/\[bot\]$/i.test(author)) {
          author += "[bot]";
        }
        const value: GitHubCredit = {
          pr: pr?.number,
          mergedAt: pr?.author ? (pr.mergedAt ?? undefined) : undefined,
          author,
          coauthors: others.flatMap((actor) =>
            actor?.user
              ? [{ login: actor.user.login, key: actor.email ? actorKey(actor.email) : undefined }]
              : [],
          ),
        };
        results.set(oid, value);
        if (pr && options.cache !== false) {
          if (Cache.size >= 256) {
            const oldest = Cache.keys().next();
            if (!oldest.done) {
              Cache.delete(oldest.value);
            }
          }
          Cache.set(prefix + oid, { value, expires: Date.now() + 300_000 });
        }
      }
    } catch (error) {
      if (options.required) {
        throw error;
      }
    }
  }
  if (options.firstTimeContributors) {
    const byPR = new Map<string, GitHubCredit>();
    const key = (credit: GitHubCredit) => `${credit.pr}:${credit.author?.toLowerCase()}`;
    for (const [oid, credit] of results) {
      const { pr, author } = credit;
      if (!pr || !credit.mergedAt || !author || /\[bot\]$/i.test(author)) {
        continue;
      }
      // A cached decision for any commit in this PR covers every selected note.
      if (credit.first !== undefined || (!byPR.has(key(credit)) && canRecognize(oid, pr, author))) {
        byPR.set(key(credit), credit);
      }
    }
    const candidates = [...byPR.values()].filter((credit) => credit.first === undefined);
    for (let i = 0; i < candidates.length; i += 10) {
      try {
        await firstMerges(token, repository, candidates.slice(i, i + 10));
      } catch (error) {
        if (options.required) {
          throw error;
        }
      }
    }
    for (const credit of results.values()) {
      if (credit.pr && credit.mergedAt) {
        credit.first ??= byPR.get(key(credit))?.first;
      }
    }
  }
  return results;
}
