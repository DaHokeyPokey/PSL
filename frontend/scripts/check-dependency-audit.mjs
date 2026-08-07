import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const SEVERITY_RANK = { info: 0, low: 1, moderate: 2, high: 3, critical: 4 };

function advisoryId(advisory) {
  const match = advisory?.url?.match(/advisories\/([^/?#]+)/);
  return match?.[1] ?? `npm:${advisory?.source ?? "unknown"}`;
}

function isGatedSeverity(severity) {
  return SEVERITY_RANK[severity] >= SEVERITY_RANK.high;
}

export function findUnapprovedFindings(report, exceptions, now = new Date()) {
  const today = now.toISOString().slice(0, 10);
  const directAdvisoriesByPackage = new Map();
  const findings = [];

  for (const [packageName, vulnerability] of Object.entries(report.vulnerabilities ?? {})) {
    if (!isGatedSeverity(vulnerability.severity)) {
      continue;
    }

    for (const advisory of (vulnerability.via ?? []).filter((item) => typeof item === "object")) {
      const id = advisoryId(advisory);
      const entry = { advisory: id, package: packageName, severity: vulnerability.severity };
      directAdvisoriesByPackage.set(packageName, [
        ...(directAdvisoriesByPackage.get(packageName) ?? []),
        entry
      ]);

      const exception = exceptions.find((item) => item.advisory === id);
      if (!exception) {
        findings.push({ ...entry, reason: "no approved exception" });
      } else if (exception.package !== packageName) {
        findings.push({ ...entry, reason: `exception applies to ${exception.package}` });
      } else if (!exception.owner || !exception.justification || !/^\d{4}-\d{2}-\d{2}$/.test(exception.expires)) {
        findings.push({ ...entry, reason: "exception is missing owner, justification, or valid expiry" });
      } else if (today > exception.expires) {
        findings.push({ ...entry, reason: `exception expired on ${exception.expires}` });
      }
    }
  }

  for (const [packageName, vulnerability] of Object.entries(report.vulnerabilities ?? {})) {
    if (!isGatedSeverity(vulnerability.severity)) {
      continue;
    }

    const transitivePackages = (vulnerability.via ?? []).filter((item) => typeof item === "string");
    if (transitivePackages.length === 0 && (vulnerability.via ?? []).length === 0) {
      findings.push({
        advisory: `npm:${packageName}`,
        package: packageName,
        severity: vulnerability.severity,
        reason: "high-severity package has no advisory metadata"
      });
    }

    for (const transitivePackage of transitivePackages) {
      if (!directAdvisoriesByPackage.has(transitivePackage)) {
        findings.push({
          advisory: `npm:${transitivePackage}`,
          package: packageName,
          severity: vulnerability.severity,
          reason: `transitive advisory source ${transitivePackage} is not evaluated`
        });
      }
    }
  }

  return findings;
}

export function parseAuditReport(output, returncode = 0) {
  let report;
  try {
    report = JSON.parse(output);
  } catch {
    throw new Error("npm audit failed: output was not valid JSON");
  }

  if (
    !report ||
    typeof report !== "object" ||
    Array.isArray(report) ||
    report.error ||
    !Number.isInteger(report.auditReportVersion) ||
    !report.vulnerabilities ||
    typeof report.vulnerabilities !== "object" ||
    Array.isArray(report.vulnerabilities) ||
    !report.metadata?.vulnerabilities
  ) {
    throw new Error("npm audit failed: output was not a vulnerability audit report");
  }
  if (returncode !== 0 && Object.keys(report.vulnerabilities).length === 0) {
    throw new Error("npm audit failed without reporting vulnerabilities");
  }

  return report;
}

function readAuditReport() {
  const npmCommand = process.platform === "win32" ? "cmd.exe" : "npm";
  const npmArgs = process.platform === "win32" ? ["/d", "/s", "/c", "npm.cmd audit --json"] : ["audit", "--json"];

  try {
    return parseAuditReport(
      execFileSync(npmCommand, npmArgs, {
        cwd: path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."),
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"]
      })
    );
  } catch (error) {
    const output = error.stdout?.toString();
    if (!output) {
      throw new Error(`npm audit could not produce JSON: ${error.message}`);
    }
    return parseAuditReport(output, error.status ?? 1);
  }
}

export function main({ readReport = readAuditReport, configuredExceptions } = {}) {
  try {
    const exceptionsPath = new URL("../../security/dependency-audit-exceptions.json", import.meta.url);
    const allExceptions =
      configuredExceptions ?? JSON.parse(readFileSync(exceptionsPath, "utf8")).exceptions ?? [];
    const exceptions = allExceptions.filter((exception) => exception.ecosystem === "npm");
    const report = readReport();
    const findings = findUnapprovedFindings(report, exceptions);
    const counts = report.metadata?.vulnerabilities ?? {};

    console.log(
      `Dependency audit: ${counts.total ?? 0} total findings ` +
        `(${counts.high ?? 0} high, ${counts.critical ?? 0} critical); ` +
        `${findings.length} unapproved high/critical`
    );

    if (counts.low || counts.moderate) {
      console.log(`Informational: ${counts.low ?? 0} low, ${counts.moderate ?? 0} moderate findings are below gate.`);
    }

    for (const finding of findings) {
      console.error(
        `${finding.severity.toUpperCase()} ${finding.package} ${finding.advisory}: ${finding.reason}`
      );
    }

    return findings.length > 0 ? 1 : 0;
  } catch (error) {
    console.error(`Dependency audit failed closed: ${error.message}`);
    return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
