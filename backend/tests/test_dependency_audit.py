from datetime import date

import pytest

from scripts.check_dependency_audit import (
    AuditPolicyError,
    find_unapproved_vulnerabilities,
    parse_audit_report,
)

EXCEPTION = {
    "ecosystem": "python",
    "advisory": "PYSEC-accepted",
    "package": "starlette",
    "owner": "PSL maintainers",
    "justification": "Temporary local-only reachability exception.",
    "expires": "2026-12-31",
}


def report(advisory: str) -> list[dict[str, object]]:
    return [
        {
            "name": "starlette",
            "version": "1.0.0",
            "vulns": [{"id": advisory, "fix_versions": ["1.1.0"]}],
        }
    ]


def test_accepts_current_python_exception() -> None:
    assert find_unapproved_vulnerabilities(report("PYSEC-accepted"), [EXCEPTION], date(2026, 8, 7)) == []


def test_rejects_unapproved_python_vulnerability() -> None:
    findings = find_unapproved_vulnerabilities(report("PYSEC-unapproved"), [EXCEPTION], date(2026, 8, 7))

    assert len(findings) == 1
    assert findings[0]["advisory"] == "PYSEC-unapproved"


def test_rejects_expired_python_exception() -> None:
    findings = find_unapproved_vulnerabilities(
        report("PYSEC-accepted"),
        [{**EXCEPTION, "expires": "2026-08-01"}],
        date(2026, 8, 7),
    )

    assert findings[0]["reason"].startswith("exception expired")


def test_parses_pip_audit_dependency_container() -> None:
    parsed = parse_audit_report(
        '{"dependencies": [{"name": "starlette", "version": "1.4.1", "vulns": []}], "fixes": []}',
        0,
    )

    assert parsed[0]["name"] == "starlette"


def test_rejects_json_operational_failure() -> None:
    with pytest.raises(AuditPolicyError, match="pip-audit failed"):
        parse_audit_report('{"error": {"code": "EAI_AGAIN"}}', 1)
