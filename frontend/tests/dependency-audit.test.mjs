import { describe, expect, it } from "vitest";
import { findUnapprovedFindings, main, parseAuditReport } from "../scripts/check-dependency-audit.mjs";

const exception = {
  ecosystem: "npm",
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

  it("accepts transitive chains that end at an approved advisory", () => {
    const result = findUnapprovedFindings(
      report({
        picomatch: {
          severity: "high",
          via: [{ source: 3, url: "https://github.com/advisories/GHSA-picomatch", severity: "high" }]
        },
        fdir: { severity: "high", via: ["picomatch"] },
        tinyglobby: { severity: "high", via: ["fdir", "picomatch"] },
        vite: { severity: "high", via: ["fdir", "tinyglobby"] },
        vitest: { severity: "high", via: ["vite", "@vitest/mocker"] },
        "@vitest/mocker": {
          severity: "moderate",
          via: [{ source: 5, url: "https://github.com/advisories/GHSA-mocker", severity: "moderate" }]
        }
      }),
      [{ ...exception, advisory: "GHSA-picomatch", package: "picomatch" }],
      new Date("2026-08-07T00:00:00Z")
    );

    expect(result).toEqual([]);
  });

  it("rejects transitive chains that never reach an advisory", () => {
    const result = findUnapprovedFindings(
      report({
        first: { severity: "high", via: ["second"] },
        second: { severity: "high", via: ["first"] },
        third: { severity: "high", via: ["moderate-only"] },
        fourth: { severity: "high", via: ["unreported"] },
        "moderate-only": {
          severity: "moderate",
          via: [{ source: 4, url: "https://github.com/advisories/GHSA-moderate", severity: "moderate" }]
        }
      }),
      [],
      new Date("2026-08-07T00:00:00Z")
    );

    expect(result.map((finding) => `${finding.package} ${finding.advisory}`)).toEqual([
      "first npm:second",
      "second npm:first",
      "third npm:third",
      "fourth npm:unreported"
    ]);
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

  it("rejects JSON-formatted npm audit operational errors", () => {
    expect(() => parseAuditReport(JSON.stringify({ error: { code: "EAI_AGAIN" } }))).toThrow(
      /npm audit failed/
    );
  });

  it("rejects a nonzero audit command with no findings", () => {
    expect(() => parseAuditReport(JSON.stringify({
      auditReportVersion: 2,
      vulnerabilities: {},
      metadata: { vulnerabilities: { total: 0 } }
    }), 1)).toThrow(/without reporting vulnerabilities/);
  });

  it("returns a failing exit code when audit execution fails", () => {
    const exitCode = main({
      configuredExceptions: [],
      readReport: () => { throw new Error("npm audit failed: EAI_AGAIN"); }
    });

    expect(exitCode).toBe(1);
  });
});
