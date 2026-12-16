import path from "node:path";

import { getPackages } from "@manypkg/get-packages";
import { Schema } from "effect";
import type { Types } from "effect";

import { readOutput } from "./apply";
import { readConfig } from "./config";
import type { Attribution, Contributor, HistoryOptions } from "./types";

const Text = Schema.NonEmptyString;
const Names = Schema.Array(Text);
const Members = Names.check(Schema.isMinLength(1));
const DatePattern = /^\d{4}-\d{2}-\d{2}$/;
const Credits = Schema.Struct({
  commit: Schema.optional(Text),
  contributors: Names,
  people: Schema.optional(
    Schema.Array(
      Schema.Struct({
        role: Schema.Literals(["author", "coauthor", "manual"]),
        login: Schema.optional(Text),
        name: Schema.optional(Text),
      }),
    ),
  ),
  issues: Schema.optional(Schema.Array(Schema.Int)),
  thanks: Schema.optional(Schema.Array(Schema.Struct({ user: Text, reason: Text }))),
  firstTimeContributor: Schema.optional(Text),
  pr: Schema.optional(Schema.Int),
  repository: Schema.optional(Text),
});

const RecordSchema = Schema.Struct({
  channel: Schema.optional(Text),
  group: Schema.optional(Text),
  id: Text,
  date: Text.check(Schema.isPattern(DatePattern)),
  title: Text,
  version: Text,
  categories: Members,
  groups: Schema.Array(
    Schema.Struct({
      key: Text,
      id: Text,
      title: Text,
      version: Text,
      packages: Members,
    }),
  ),
  packages: Schema.Array(
    Schema.Struct({
      name: Text,
      oldVersion: Text,
      version: Text,
      type: Schema.Literals(["patch", "minor", "major"]),
      changesetIds: Names,
      dependencies: Schema.Record(Text, Text),
    }),
  ).check(Schema.isMinLength(1)),
  entries: Schema.Array(
    Schema.Struct({
      id: Text,
      changesetId: Text,
      category: Text,
      title: Schema.String,
      summary: Schema.String,
      details: Schema.String,
      critical: Schema.optional(Schema.Boolean),
      footnotes: Schema.optional(Schema.Record(Text, Text)),
      packages: Members,
      attribution: Schema.optional(Credits),
    }),
  ),
});
const Archive = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  releases: Schema.Array(RecordSchema),
});

// JSON arrays are mutable. Keep the category list compatible with the Release API.
type RecordData = typeof RecordSchema.Type;
export type HistoricalRelease = Types.DeepMutable<Omit<RecordData, "categories">> & {
  categories: RecordData["categories"];
};
export type HistoricalGroup = HistoricalRelease["groups"][number];
export type ReleaseHistory = Types.Mutable<Omit<typeof Archive.Type, "releases">> & {
  releases: Array<HistoricalRelease>;
};

function isHistory(value: unknown): value is ReleaseHistory {
  return Schema.is(Archive)(value);
}

export function parseHistory(file: string, before: string | null): Array<HistoricalRelease> {
  if (before === null) {
    return [];
  }
  try {
    const data: unknown = JSON.parse(before);
    // Validate in place. Never strip fields from earlier releases while appending.
    if (!isHistory(data)) {
      throw new Error("Expected a schemaVersion 1 release archive.");
    }
    const ids = new Set<string>();
    for (const release of data.releases) {
      if (ids.has(release.id)) {
        throw new Error(`Duplicate release ${release.id}.`);
      }
      ids.add(release.id);
      const packages = new Set(release.packages.map((pkg) => pkg.name));
      if (
        release.entries.some(
          (entry) =>
            !release.categories.includes(entry.category) ||
            entry.packages.some((name) => !packages.has(name)),
        ) ||
        release.groups.some((group) => group.packages.some((name) => !packages.has(name)))
      ) {
        throw new Error(`Unknown category or package in ${release.id}.`);
      }
    }
    return data.releases;
  } catch (error) {
    throw new Error(
      `${file}: Invalid release history. ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
}

export function serializeHistory(releases: Array<HistoricalRelease>) {
  return JSON.stringify({ schemaVersion: 1, releases } satisfies ReleaseHistory, null, 2) + "\n";
}

export function appendHistory(file: string, before: string | null, record: HistoricalRelease) {
  if (!Schema.is(RecordSchema)(record)) {
    throw new Error(`${file}: Invalid incoming release record.`);
  }
  const releases = parseHistory(file, before);
  if (releases.some((release) => release.id === record.id)) {
    throw new Error(`${file}: Already recorded release ${record.id}.`);
  }
  return serializeHistory([record, ...releases]);
}

function people(credit?: Attribution) {
  return [
    ...(credit?.contributors ?? []).map((login) => ({ key: "@" + login.toLowerCase(), login })),
    ...(credit?.people ?? []).flatMap(({ name }) =>
      name ? [{ key: name.toLowerCase(), name }] : [],
    ),
  ];
}

function scope(release: HistoricalRelease, options: HistoryOptions): Array<HistoricalRelease> {
  if (options.channel && options.channel !== (release.channel ?? "stable")) {
    return [];
  }
  if (options.group) {
    const group = release.groups.find((item) => item.key === options.group);
    if (!group) {
      return [];
    }
    return [
      {
        ...release,
        title: group.title,
        version: group.version,
        group: group.key,
        groups: [group],
        packages: release.packages.filter((pkg) => group.packages.includes(pkg.name)),
      },
    ];
  }
  if (options.package) {
    const pkg = release.packages.find((item) => item.name === options.package);
    if (!pkg) {
      return [];
    }
    return [{ ...release, title: pkg.name, version: pkg.version, packages: [pkg] }];
  }
  return [release];
}

// Apply credits after locating the range. Its starting release may have no changes by this author.
function filterEntries(release: HistoricalRelease, author?: string): Array<HistoricalRelease> {
  const names = new Set(release.packages.map((pkg) => pkg.name));
  const entries = release.entries.flatMap((entry) => {
    if (
      author &&
      !people(entry.attribution).some(({ key }) => key === author || key === "@" + author)
    ) {
      return [];
    }
    const packages = entry.packages.filter((name) => names.has(name));
    return packages.length ? [{ ...entry, packages }] : [];
  });
  let packages = release.packages;
  if (author) {
    if (!entries.length) {
      return [];
    }
    const ids = new Set(entries.map((entry) => entry.changesetId));
    packages = packages.flatMap((pkg) => {
      const changesetIds = pkg.changesetIds.filter((id) => ids.has(id));
      return changesetIds.length ? [{ ...pkg, changesetIds, dependencies: {} }] : [];
    });
  }
  const groups = release.groups.flatMap((group) => {
    const members = group.packages.filter((name) => packages.some((pkg) => pkg.name === name));
    return members.length ? [{ ...group, packages: members }] : [];
  });
  return [{ ...release, entries, packages, groups }];
}

function locate(releases: Array<HistoricalRelease>, value: string) {
  const exact = releases.find((release) => release.id === value);
  if (exact) {
    return exact;
  }
  const matches = releases.filter(
    (release) =>
      release.version === value ||
      (release.group
        ? release.groups[0]?.id === value
        : release.packages.some((pkg) => pkg.version === value)),
  );
  if (matches.length > 1) {
    throw new Error(`Ambiguous release "${value}". Use its workspace release ID.`);
  }
  if (!matches[0]) {
    throw new Error(`Unknown release "${value}".`);
  }
  return matches[0];
}

export async function readHistory(options: HistoryOptions) {
  if (options.package && options.group) {
    throw new Error("Select either a group or a package.");
  }
  const { rootDir } = await getPackages(path.resolve(options.cwd ?? process.cwd()));
  const { history } = await readConfig(rootDir);
  if (!history) {
    throw new Error("Set history: true in your Changepress configuration to record releases.");
  }
  const records = parseHistory(history.path, await readOutput(rootDir, history.path));
  const { since, release, author } = options;
  // A workspace cutoff can fall between two releases of the selected package or group.
  const cutoff = since ? records.findIndex((item) => item.id === since) : -1;
  const range = cutoff < 0 ? records : records.slice(0, cutoff + 1);
  let releases = range.flatMap((record) => scope(record, options));
  if (since && cutoff < 0) {
    if (DatePattern.test(since)) {
      if (
        !Number.isFinite(Date.parse(since)) ||
        new Date(since).toISOString().slice(0, 10) !== since
      ) {
        throw new Error(`Invalid date "${since}".`);
      }
      releases = releases.filter((item) => item.date >= since);
    } else {
      releases = releases.slice(0, releases.indexOf(locate(releases, since)) + 1);
    }
  }
  if (release) {
    releases = [locate(releases, release)];
  }
  return releases.flatMap((item) => filterEntries(item, author?.toLowerCase()));
}

export function summarizeContributors(releases: Array<HistoricalRelease>) {
  const totals = new Map<string, Contributor>();
  for (const release of releases) {
    const seen = new Map<string, Set<string>>();
    for (const entry of release.entries) {
      for (const { key, ...person } of people(entry.attribution)) {
        const changes = seen.get(key) ?? new Set<string>();
        if (changes.has(entry.changesetId)) {
          continue;
        }
        const total = totals.get(key) ?? {
          ...person,
          changesets: 0,
          releases: 0,
          firstRelease: release.id,
          lastRelease: release.id,
        };
        if (!changes.size) {
          total.releases++;
        }
        total.firstRelease = release.id;
        total.changesets++;
        totals.set(key, total);
        changes.add(entry.changesetId);
        seen.set(key, changes);
      }
    }
  }
  return [...totals].sort(([a], [b]) => a.localeCompare(b, "en")).map(([, total]) => total);
}
