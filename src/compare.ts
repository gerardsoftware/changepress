import { repositorySlug } from "./attribution";
import type { ReleasePackage } from "./types";

export function validateCompare(compare: boolean | string) {
  if (typeof compare === "boolean") {
    return;
  }
  const sample = compare.replaceAll("{version}", "1.0.0").replaceAll("{package}", "pkg");
  if (!compare.includes("{version}") || /[{}]/.test(sample)) {
    throw new Error("Comparison tags require {version} and may also use {package}.");
  }
  if (
    /[\p{Cc}\s~^:?*[\\]/u.test(sample) ||
    sample.includes("..") ||
    sample.endsWith(".") ||
    sample.split("/").some((part) => !part || part.startsWith(".") || part.endsWith(".lock"))
  ) {
    throw new Error(`Invalid comparison tag template "${compare}". Use a Git tag pattern.`);
  }
}

function tagRef(template: string, name: string, version: string) {
  const tag = template.replaceAll("{package}", () => name).replaceAll("{version}", () => version);
  // Parentheses are valid in Git tags but can close a Markdown link.
  return encodeURIComponent(tag).replaceAll("(", "%28").replaceAll(")", "%29");
}

export function comparisonLinks(
  packages: Array<ReleasePackage>,
  repository: string | undefined,
  compare: boolean | string,
  monorepo: boolean,
): string {
  if (compare === false || !packages.length) {
    return "";
  }
  validateCompare(compare);
  const slug = repositorySlug(repository);
  if (!slug) {
    throw new Error("Set attribution.repository to owner/repo for GitHub comparison links.");
  }
  const template = compare === true ? (monorepo ? "{package}@{version}" : "v{version}") : compare;
  const links = packages.map(({ name, oldVersion, version }) => {
    const from = tagRef(template, name, oldVersion);
    const to = tagRef(template, name, version);
    return `- [\`${name}\` ${oldVersion} → ${version}](https://github.com/${slug}/compare/${from}...${to})`;
  });
  return `### Full Changelog\n\n${links.join("\n")}`;
}
