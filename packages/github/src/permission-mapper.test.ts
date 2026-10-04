import { describe, expect, it } from "vitest";
import { mapInstallationPermissions } from "./permission-mapper.js";
import { GH_SCOPES } from "./scopes.js";

describe("mapInstallationPermissions", () => {
  it("maps write grants to read+write capabilities", () => {
    const scopes = mapInstallationPermissions({ contents: "write", issues: "write", metadata: "read" });
    expect(scopes).toContain(GH_SCOPES.CONTENTS_READ);
    expect(scopes).toContain(GH_SCOPES.CONTENTS_WRITE);
    expect(scopes).toContain(GH_SCOPES.ISSUES_READ);
    expect(scopes).toContain(GH_SCOPES.ISSUES_WRITE);
    expect(scopes).toContain(GH_SCOPES.METADATA_READ);
  });

  it("maps read grants without write (least privilege)", () => {
    const scopes = mapInstallationPermissions({ pull_requests: "read", metadata: "read" });
    expect(scopes).toContain(GH_SCOPES.PULL_REQUESTS_READ);
    expect(scopes).not.toContain(GH_SCOPES.PULL_REQUESTS_WRITE);
  });

  it("maps actions write to actions read+write", () => {
    const scopes = mapInstallationPermissions({ actions: "write" });
    expect(scopes).toContain(GH_SCOPES.ACTIONS_READ);
    expect(scopes).toContain(GH_SCOPES.ACTIONS_WRITE);
  });

  it("returns an empty set for no permissions", () => {
    expect(mapInstallationPermissions(undefined)).toEqual([]);
    expect(mapInstallationPermissions({})).toEqual([]);
  });

  it("infers metadata.read from a contents grant", () => {
    expect(mapInstallationPermissions({ contents: "read" })).toContain(GH_SCOPES.METADATA_READ);
  });
});
