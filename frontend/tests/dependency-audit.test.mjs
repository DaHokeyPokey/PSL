import { describe, expect, it } from "vitest";
import { findUnapprovedFindings } from "../scripts/check-dependency-audit.mjs";

const exception = {
  advisory: "GHSA-accepted",
  package: "react-router",
  owner: "PSL maintainers",
  justification: "Accepted while PSL remains a client-only SPA without React Router RSC APIs.",
  expires: "2026-12-31"
};

function report(vulnerabilities) {
  return { vulnerabilities };
}

describe("dependency audit policy", () => {
  it("accepts documented transitive findings", () => {
    const result = findUnapprovedFindings(
      report({
        "react-router": {
          severity: "high",
          via: [{ source: 1, url: "https://github.com/advisories/GHSA-accepted", severity: "high" }]
        },
        "react-router-dom": { severity: "high", via: ["react-router"] }
      }),
      [exception],
      new Date("2026-08-07T00:00:00Z")
    );

    expect(result).toEqual([]);
  });

  it("rejects high-severity findings without an exception", () => {
    const result = findUnapprovedFindings(
      report({
        vite: {
          severity: "high",
          via: [{ source: 2, url: "https://github.com/advisories/GHSA-unapproved", severity: "high" }]
        }
      }),
      [exception],
      new Date("2026-08-07T00:00:00Z")
    );

    expect(result).toHaveLength(1);
    expect(result[0].advisory).toBe("GHSA-unapproved");
  });

  it("rejects expired exceptions", () => {
    const result = findUnapprovedFindings(
      report({
        "react-router": {
          severity: "high",
          via: [{ source: 1, url: "https://github.com/advisories/GHSA-accepted", severity: "high" }]
        }
      }),
      [{ ...exception, expires: "2026-08-01" }],
      new Date("2026-08-07T00:00:00Z")
    );

    expect(result).toHaveLength(1);
    expect(result[0].reason).toMatch(/expired/);
  });
});
