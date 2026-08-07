from __future__ import annotations

import argparse
import json
import subprocess
import sys
import tempfile
from datetime import date
from pathlib import Path
from typing import Any


class AuditPolicyError(RuntimeError):
    """Raised when pip-audit cannot provide a trustworthy report."""


def parse_audit_report(output: str, returncode: int) -> list[dict[str, Any]]:
    try:
        payload = json.loads(output)
    except json.JSONDecodeError as exc:
        raise AuditPolicyError("pip-audit failed: output was not valid JSON") from exc

    if isinstance(payload, dict):
        report = payload.get("dependencies")
    else:
        report = payload

    if not isinstance(report, list):
        raise AuditPolicyError("pip-audit failed: output was not an audit report")
    if returncode not in (0, 1):
        raise AuditPolicyError(f"pip-audit failed with exit code {returncode}")
    if returncode == 1 and not any(item.get("vulns") for item in report if isinstance(item, dict)):
        raise AuditPolicyError("pip-audit failed without reporting vulnerabilities")

    return report


def _python_exceptions(exceptions: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    result: dict[str, dict[str, Any]] = {}
    for exception in exceptions:
        if exception.get("ecosystem") != "python":
            continue

        required = ("advisory", "package", "owner", "justification", "expires")
        if any(not exception.get(field) for field in required):
            raise AuditPolicyError("Python dependency exception is missing required fields")
        try:
            date.fromisoformat(exception["expires"])
        except (TypeError, ValueError) as exc:
            raise AuditPolicyError("Python dependency exception has invalid expiry") from exc
        advisory = exception["advisory"]
        if advisory in result:
            raise AuditPolicyError(f"Duplicate Python dependency exception: {advisory}")
        result[advisory] = exception
    return result


def find_unapproved_vulnerabilities(
    report: list[dict[str, Any]],
    exceptions: list[dict[str, Any]],
    today: date,
) -> list[dict[str, str]]:
    exception_map = _python_exceptions(exceptions)
    findings: list[dict[str, str]] = []

    for dependency in report:
        if not isinstance(dependency, dict) or not isinstance(dependency.get("vulns"), list):
            raise AuditPolicyError("pip-audit failed: malformed vulnerability entry")

        package = str(dependency.get("name", "unknown"))
        for vulnerability in dependency["vulns"]:
            if not isinstance(vulnerability, dict) or not vulnerability.get("id"):
                raise AuditPolicyError("pip-audit failed: vulnerability is missing an advisory ID")

            advisory = str(vulnerability["id"])
            exception = exception_map.get(advisory)
            if exception is None:
                findings.append(
                    {"advisory": advisory, "package": package, "reason": "no approved exception"}
                )
            elif exception["package"] != package:
                findings.append(
                    {
                        "advisory": advisory,
                        "package": package,
                        "reason": f"exception applies to {exception['package']}",
                    }
                )
            elif today > date.fromisoformat(exception["expires"]):
                findings.append(
                    {
                        "advisory": advisory,
                        "package": package,
                        "reason": f"exception expired on {exception['expires']}",
                    }
                )

    return findings


def _load_exceptions() -> list[dict[str, Any]]:
    path = Path(__file__).resolve().parents[2] / "security" / "dependency-audit-exceptions.json"
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise AuditPolicyError(f"Cannot load dependency exceptions: {path}") from exc
    exceptions = data.get("exceptions")
    if not isinstance(exceptions, list) or any(not isinstance(item, dict) for item in exceptions):
        raise AuditPolicyError("Dependency exceptions must contain an array of objects")
    return exceptions


def main() -> int:
    parser = argparse.ArgumentParser(description="Apply PSL Python dependency audit policy.")
    parser.add_argument("--requirements-file", required=True, type=Path)
    args = parser.parse_args()

    with tempfile.NamedTemporaryFile(suffix=".json", delete=False) as output_file:
        output_path = Path(output_file.name)

    try:
        result = subprocess.run(
            [
                sys.executable,
                "-m",
                "pip_audit",
                "--strict",
                "--format",
                "json",
                "--output",
                str(output_path),
                "--requirement",
                str(args.requirements_file),
            ],
            capture_output=True,
            text=True,
            check=False,
        )

        try:
            report = parse_audit_report(output_path.read_text(encoding="utf-8"), result.returncode)
            findings = find_unapproved_vulnerabilities(report, _load_exceptions(), date.today())
        except (AuditPolicyError, OSError) as exc:
            print(str(exc), file=sys.stderr)
            return 1
    finally:
        output_path.unlink(missing_ok=True)

    vulnerability_count = sum(len(item["vulns"]) for item in report)
    print(
        f"Python dependency audit: {vulnerability_count} findings; "
        f"{len(findings)} unapproved"
    )
    for finding in findings:
        print(
            f"{finding['package']} {finding['advisory']}: {finding['reason']}",
            file=sys.stderr,
        )

    return 1 if findings else 0


if __name__ == "__main__":
    raise SystemExit(main())
