import { describe, expect, it } from "vitest";

import { comparisonLinks, validateCompare } from "../src/compare";
import type { ReleasePackage } from "../src/types";

const Core: ReleasePackage = {
  name: "@app/core",
  type: "minor",
  oldVersion: "1.2.0",
  version: "1.3.0",
  changesetIds: ["profiles"],
  dependencies: {},
};

describe("GitHub comparison links", () => {
  it("uses v-prefixed tags for a standalone package", () => {
    expect(comparisonLinks([Core], "git+https://github.com/app/sdk.git", true, false)).toBe(
      "### Full Changelog\n\n- [`@app/core` 1.2.0 → 1.3.0](https://github.com/app/sdk/compare/v1.2.0...v1.3.0)",
    );
  });

  it("compares each monorepo package's tags even for a single selected package", () => {
    const cli = { ...Core, name: "cli", oldVersion: "4.0.0", version: "4.0.1" };
    const core = comparisonLinks([Core], "git@github.com:app/sdk.git", true, true);
    expect(core).toContain("/compare/%40app%2Fcore%401.2.0...%40app%2Fcore%401.3.0)");
    expect(comparisonLinks([Core, cli], "app/sdk", true, true)).toBe(
      core +
        "\n- [`cli` 4.0.0 → 4.0.1](https://github.com/app/sdk/compare/cli%404.0.0...cli%404.0.1)",
    );
  });

  it("encodes custom tag components without breaking Markdown", () => {
    const links = comparisonLinks([Core], "app/sdk", "build(1)/{package}#{version}", true);
    expect(links).toContain(
      "build%281%29%2F%40app%2Fcore%231.2.0...build%281%29%2F%40app%2Fcore%231.3.0)",
    );
  });

  it("requires a valid repository only for enabled comparisons with releases", () => {
    expect(comparisonLinks([Core], undefined, false, false)).toBe("");
    expect(comparisonLinks([], undefined, true, false)).toBe("");
    for (const repository of [undefined, "https://gitlab.com/app/sdk", "app/.."]) {
      expect(() => comparisonLinks([Core], repository, true, false)).toThrow("owner/repo");
    }
  });

  it.each([
    "",
    "{package}",
    "{unknown}/{version}",
    "../{version}",
    "tag {version}",
    "{version}.lock",
  ])("rejects invalid tag template %s", (template) =>
    expect(() => validateCompare(template)).toThrow(/tag/i),
  );
});
