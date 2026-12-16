import type { NewChangeset } from "@changesets/types";
import { Schema } from "effect";

import { readGitCredits } from "./git-credits";
import type { GitCredit } from "./git-credits";
import { githubCredits } from "./github";
import type { GitHubCredit } from "./github";
import type { Attribution, AttributionConfig, Credit } from "./types";

export function repositorySlug(value: string | undefined) {
  const slug = value
    ?.trim()
    .replace(
      /^(?:github:|git@github\.com:|(?:git\+)?(?:https?|git|ssh):\/\/(?:git@)?github\.com[/:])/i,
      "",
    )
    .replace(/(?:\.git)?\/?$/i, "");
  return slug && /^[\w-]+\/(?!\.{1,2}$)[\w.-]+$/.test(slug) ? slug : undefined;
}

const Login = Schema.String.check(Schema.isPattern(/^@?[\w-]+(?:\[bot\])?$/i));
const NumberRef = Schema.Int.check(Schema.isGreaterThan(0));
const Manual = Schema.Struct({
  contributors: Schema.optional(Schema.Array(Login)),
  pr: Schema.optional(NumberRef),
  issues: Schema.optional(Schema.Array(NumberRef)),
  thanks: Schema.optional(
    Schema.Array(
      Schema.Struct({
        user: Login,
        reason: Schema.String.check(Schema.isPattern(/^[^\r\n]*\S[^\r\n]*$/u)),
      }),
    ),
  ),
});
const Override = Schema.Struct({
  ...Manual.fields,
  automatic: Schema.optional(Schema.Boolean),
});

function manualCredits({ id, metadata }: NewChangeset) {
  try {
    const base = Schema.decodeUnknownSync(Manual)(metadata ?? {});
    const override = Schema.decodeUnknownSync(Override)(
      metadata?.attribution === undefined ? {} : metadata.attribution,
      { onExcessProperty: "error" },
    );
    return { ...base, ...override };
  } catch (error) {
    throw new Error(
      `.changeset/${id}.md: Invalid attribution metadata. ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
}

export function validateAttributions(changesets: ReadonlyArray<NewChangeset>) {
  for (const change of changesets) {
    manualCredits(change);
  }
}

function loginOf(name: string) {
  return name.replace(/^@/, "");
}

function keyOf(name: string) {
  return loginOf(name).toLowerCase();
}

function combine(
  manual: ReturnType<typeof manualCredits>,
  options: AttributionConfig,
  excluded: Set<string>,
  repository?: string,
  git?: GitCredit,
  github?: GitHubCredit,
): Attribution | undefined {
  const allowed = (name: string) =>
    !excluded.has(keyOf(name)) && (options.excludeBots === false || !/\[bot\]$/i.test(name));
  const people = new Map<string, Credit>();
  function add(role: Credit["role"], login?: string, name?: string) {
    const value = login ?? name;
    if (!value || !allowed(value)) {
      return;
    }
    const previous = people.get(keyOf(value));
    if (previous && (!login || previous.login)) {
      return;
    }
    people.set(keyOf(value), login ? { role, login: loginOf(login) } : { role, name });
  }
  const local = options.provider === "github" ? undefined : git;
  add("author", github?.author ?? local?.author, local?.authorName);
  if (options.coauthors !== false) {
    const linked = github?.coauthors ?? [];
    for (const actor of linked) {
      add("coauthor", actor.login);
    }
    for (const actor of local?.coauthors ?? []) {
      if (!linked.some((user) => user.key === actor.key)) {
        add("coauthor", actor.login, actor.name);
      }
    }
  }
  for (const user of manual.contributors ?? []) {
    add("manual", user);
  }
  const pr = manual.pr ?? github?.pr;
  const issues = [...new Set(manual.issues)];
  const thanks = manual.thanks
    ?.filter(({ user }) => allowed(user))
    .map(({ user, reason }) => ({ user: loginOf(user), reason }));
  if (!people.size && !pr && !issues.length && !thanks?.length) {
    return;
  }
  const contributors = [...people.values()].flatMap((person) =>
    person.login ? [person.login] : [],
  );
  const result: Attribution = { contributors };
  if (people.size) {
    result.people = [...people.values()];
  }
  if (git && (github || options.provider !== "github")) {
    result.commit = git.commit;
  }
  if (pr) {
    result.pr = pr;
  }
  if (repository && (github || pr || issues.length)) {
    result.repository = repository;
  }
  if (issues.length) {
    result.issues = issues;
  }
  if (thanks?.length) {
    result.thanks = thanks;
  }
  if (
    options.firstTimeContributors &&
    github?.first &&
    github.author &&
    pr === github.pr &&
    people.get(keyOf(github.author))?.role === "author"
  ) {
    result.firstTimeContributor = github.author;
  }
  return result;
}

export async function getAttributions(
  root: string,
  changesets: ReadonlyArray<NewChangeset>,
  options: AttributionConfig | false,
  repository?: string,
  {
    offline = false,
    writing = false,
    firstIds,
  }: { offline?: boolean; writing?: boolean; firstIds?: Set<string> } = {},
): Promise<Map<string, Attribution>> {
  const credits = new Map<string, Attribution>();
  if (!options || !changesets.length) {
    return credits;
  }
  const notes = changesets.map((change) => ({ id: change.id, manual: manualCredits(change) }));
  const ids = notes.flatMap(({ id, manual }) =>
    manual.automatic !== false && options.provider !== "manual" ? [id] : [],
  );
  const excluded = new Set(options.exclude?.map(keyOf));
  if (options.includeMaintainers === false) {
    for (const name of options.maintainers ?? []) {
      excluded.add(keyOf(name));
    }
  }

  const slug = repositorySlug(options.repository ?? process.env.GITHUB_REPOSITORY ?? repository);
  const token = process.env.GITHUB_TOKEN;
  const needsGitHub = ids.length > 0 && options.provider !== "git";
  const required = options.required && (writing || !offline);
  if (needsGitHub && required) {
    if (offline) {
      throw new Error("Cannot version offline with required GitHub attribution.");
    }
    if (!token) {
      throw new Error("Set GITHUB_TOKEN for required attribution.");
    }
    if (!slug) {
      throw new Error("Set attribution.repository to owner/repo.");
    }
  }
  const local = await readGitCredits(root, ids);
  if (required) {
    for (const id of ids) {
      if (!local.has(id)) {
        throw new Error(
          `Commit .changeset/${id}.md and use a full checkout for required attribution.`,
        );
      }
    }
  }
  const canRecognize = (oid: string, pr: number, author: string) =>
    !excluded.has(keyOf(author)) &&
    notes.some(
      ({ id, manual }) =>
        (!firstIds || firstIds.has(id)) &&
        local.get(id)?.commit === oid &&
        (manual.pr === undefined || manual.pr === pr),
    );
  const remote =
    needsGitHub && !offline && slug && token
      ? await githubCredits(
          slug,
          token,
          [...local.values()].map((credit) => credit.commit),
          options,
          canRecognize,
        )
      : new Map<string, GitHubCredit>();
  for (const { id, manual } of notes) {
    const git = local.get(id);
    const github = git && remote.get(git.commit);
    const credit = combine(manual, options, excluded, slug, git, github);
    if (credit) {
      credits.set(id, credit);
    }
  }
  return credits;
}
