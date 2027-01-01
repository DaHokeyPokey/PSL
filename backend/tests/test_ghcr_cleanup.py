from __future__ import annotations

import argparse
import base64
import hashlib
import json
import sys
import urllib.error
from collections.abc import Callable, Iterable
from dataclasses import replace
from email.message import Message
from pathlib import Path
from unittest.mock import MagicMock, Mock

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from scripts.ghcr_cleanup import (  # type: ignore[import-not-found]  # noqa: E402
    DEFAULT_RETENTION_COUNT,
    CleanupError,
    DecisionAction,
    GHCRRegistryClient,
    GitHubPackagesClient,
    HttpRequestError,
    OCIReport,
    PackageVersion,
    ProtectionConfig,
    Snapshot,
    _authorized_deletion,
    _snapshot,
    classify_versions,
    collect_protected_oci_digests,
    format_decision,
    paginate_versions,
    parse_digest_values,
    parse_package_version,
    parse_protection_config,
    resolve_current_tag_digests,
    revalidate_candidate,
    run,
)


def digest(char: str) -> str:
    return f"sha256:{hashlib.sha256(char.encode()).hexdigest()}"


def version(
    version_id: int,
    day: int,
    *,
    tags: tuple[str, ...] = (),
    image_digest: str | None = None,
    metadata_complete: bool = True,
) -> PackageVersion:
    return PackageVersion(
        id=version_id,
        digest=image_digest or digest(chr(97 + version_id % 26)),
        tags=tags,
        created_at=f"2026-01-{day:02d}T00:00:00+00:00",
        metadata_complete=metadata_complete,
    )


def test_tagged_versions_are_always_retained() -> None:
    tagged = version(1, 1, tags=("v1.0.0",))

    plan = classify_versions([tagged], retention_count=0)

    assert plan.decision_for(tagged.id).action is DecisionAction.KEEP
    assert "tagged" in plan.decision_for(tagged.id).reason


def test_current_nightly_and_latest_digests_are_retained_even_when_untagged() -> None:
    nightly = version(1, 1, image_digest=digest("n"))
    latest = version(2, 2, image_digest=digest("l"))

    plan = classify_versions(
        [nightly, latest],
        retention_count=0,
        current_tag_digests={nightly.digest, latest.digest},
    )

    assert plan.decision_for(nightly.id).action is DecisionAction.KEEP
    assert plan.decision_for(latest.id).action is DecisionAction.KEEP
    assert all("current" in plan.decision_for(item.id).reason for item in (nightly, latest))


def test_leftover_beta_image_is_no_channel_and_is_kept_only_for_its_tag() -> None:
    # D-310: beta is no channel. Its last image is not a current channel digest; the rule that
    # keeps every tagged version still keeps it, like any other non-moving tag.
    leftover = version(1, 1, tags=("beta",), image_digest=digest("b"))
    latest = version(2, 2, tags=("latest",), image_digest=digest("l"))
    resolution = resolve_current_tag_digests([leftover, latest])

    plan = classify_versions(
        [leftover, latest], retention_count=0, current_tag_digests=resolution.digests
    )

    assert resolution.digests == frozenset({latest.digest})
    assert plan.decision_for(leftover.id).action is DecisionAction.KEEP
    assert plan.decision_for(leftover.id).reason == "tagged: beta"


def test_default_retention_keeps_channels_but_no_extra_history() -> None:
    channels = [
        version(index, index, tags=(tag,))
        for index, tag in enumerate(("nightly", "latest"), start=1)
    ]
    old = version(3, 3)

    plan = classify_versions([*channels, old])

    assert DEFAULT_RETENTION_COUNT == 0
    assert not plan.historical_retained
    assert plan.deletion_candidates == (old,)
    assert all(plan.decision_for(item.id).action is DecisionAction.KEEP for item in channels)


def test_configurable_retention_count_keeps_newest_eligible_history() -> None:
    history = [version(index, index) for index in range(1, 6)]

    plan = classify_versions(history, retention_count=2)

    assert [item.id for item in plan.historical_retained] == [5, 4]
    assert [item.id for item in plan.deletion_candidates] == [3, 2, 1]


def test_history_order_is_deterministic_when_created_at_ties() -> None:
    first = version(1, 1, image_digest=digest("a"))
    second = version(2, 1, image_digest=digest("b"))

    plan = classify_versions([first, second], retention_count=1)

    assert [item.id for item in plan.historical_retained] == [2]
    assert [item.id for item in plan.deletion_candidates] == [1]


def test_package_metadata_fixture_resolves_moving_tags_by_digest() -> None:
    nightly = parse_package_version(
        {
            "id": 1,
            "name": digest("n"),
            "created_at": "2026-01-01T00:00:00Z",
            "metadata": {"container": {"tags": ["nightly"]}},
        }
    )
    latest = parse_package_version(
        {
            "id": 2,
            "name": digest("l"),
            "created_at": "2026-01-02T00:00:00Z",
            "metadata": {"container": {"tags": ["latest"]}},
        }
    )

    resolution = resolve_current_tag_digests([nightly, latest])

    assert resolution.complete
    assert resolution.digests == frozenset({nightly.digest, latest.digest})
    assert all(item.metadata_complete for item in (nightly, latest))


def test_package_metadata_without_tags_fails_safe() -> None:
    parsed = parse_package_version(
        {
            "id": 1,
            "name": digest("u"),
            "created_at": "2026-01-01T00:00:00Z",
            "metadata": {"container": {}},
        }
    )

    assert not parsed.metadata_complete


def test_package_version_pagination_fetches_every_page() -> None:
    first_page = [
        {"id": index, "name": digest("a"), "created_at": "2026-01-01T00:00:00Z"}
        for index in range(100)
    ]
    second_page = [{"id": 101, "name": digest("b"), "created_at": "2026-01-02T00:00:00Z"}]
    calls: list[int] = []

    def fetch(page: int, per_page: int) -> list[dict[str, object]]:
        calls.append(page)
        return {1: first_page, 2: second_page}[page]

    pages = list(paginate_versions(fetch, per_page=100))

    assert calls == [1, 2]
    assert len(pages) == 101


def test_pagination_failure_is_not_treated_as_empty_history() -> None:
    def fetch(page: int, per_page: int) -> list[dict[str, object]]:
        raise CleanupError("GitHub API unavailable")

    with pytest.raises(CleanupError, match="GitHub API unavailable"):
        list(paginate_versions(fetch))


def test_ambiguous_metadata_fails_safe() -> None:
    ambiguous = version(1, 1, metadata_complete=False)

    plan = classify_versions(
        [ambiguous],
        retention_count=0,
        safety_complete=False,
        safety_reason="package metadata incomplete",
    )

    assert plan.decision_for(ambiguous.id).action is DecisionAction.SKIP
    assert not plan.deletion_candidates


@pytest.mark.parametrize("tag", ["nightly", "latest"])
def test_ambiguous_current_tag_resolution_blocks_deletion(tag: str) -> None:
    old = version(3, 3)
    versions = [version(1, 1, tags=(tag,)), version(2, 2, tags=(tag,)), old]
    resolution = resolve_current_tag_digests(versions)

    plan = classify_versions(
        versions,
        retention_count=0,
        current_tag_digests=resolution.digests,
        safety_complete=resolution.complete,
        safety_reason=resolution.reason,
    )

    assert not resolution.complete
    assert plan.decision_for(old.id).action is DecisionAction.SKIP
    assert not plan.deletion_candidates


class FakePackages:
    def __init__(self, versions: tuple[PackageVersion, ...]) -> None:
        self.versions = versions

    def list_versions(self) -> tuple[PackageVersion, ...]:
        return self.versions


class SnapshotRegistry:
    def __init__(self, root: str, child: str) -> None:
        self.root = root
        self.child = child

    def resolve_tag(self, tag: str) -> str | None:
        return self.root if tag == "latest" else None

    def get_manifest(self, image_digest: str) -> dict[str, object]:
        if image_digest == self.root:
            return {
                "mediaType": "application/vnd.oci.image.index.v1+json",
                "manifests": [{"digest": self.child}],
            }
        return {
            "mediaType": "application/vnd.oci.artifact.manifest.v1+json",
            "blobs": [],
        }

    def get_referrers(self, image_digest: str) -> list[dict[str, str]]:
        return []


def package_response(body: object, etag: str) -> MagicMock:
    response = MagicMock(status=200, headers={"ETag": etag})
    response.__enter__.return_value = response
    response.read.return_value = json.dumps(body).encode()
    return response


def package_http_error(status: int, **headers: str) -> urllib.error.HTTPError:
    message = Message()
    for name, value in headers.items():
        message[name] = value
    return urllib.error.HTTPError("", status, "test", message, None)


def test_conditional_inventory_rechecks_every_page_and_sees_new_tags() -> None:
    items = [
        {
            "id": i,
            "name": digest(str(i)),
            "created_at": "2026-01-01T00:00:00Z",
            "metadata": {"container": {"tags": []}},
        }
        for i in range(1, 102)
    ]
    tagged = dict(items[-1], metadata={"container": {"tags": ["nightly"]}})
    opener = Mock(
        side_effect=[
            package_response(items[:100], 'W/"page1"'),
            package_response(items[100:], '"page2"'),
            package_http_error(304, ETag='"page1"'),
            package_response([tagged], '"changed"'),
        ]
    )
    client = GitHubPackagesClient("token", opener=opener)

    before = client.list_versions()
    after = client.list_versions()

    assert len(before) == len(after) == 101
    assert before[:-1] == after[:-1]
    assert before[-1].tags == () and after[-1].tags == ("nightly",)
    assert [call.args[0].get_header("If-none-match") for call in opener.call_args_list] == [
        None, None, 'W/"page1"', '"page2"',
    ]


def test_conditional_protection_reuses_only_a_matching_validator() -> None:
    content = base64.b64encode(b'{"protected_digests":[],"deployed_digests":[]}').decode()
    opener = Mock(
        side_effect=[
            package_response({"encoding": "base64", "content": content}, '"config"'),
            package_http_error(304, ETag='"config"'),
            package_http_error(304, ETag='"other"'),
        ]
    )
    client = GitHubPackagesClient("token", opener=opener)
    first = client.get_protection_config()
    assert client.get_protection_config() == first
    assert opener.call_args.args[0].get_header("If-none-match") == '"config"'
    with pytest.raises(CleanupError):
        client.get_protection_config()


def test_conditional_never_reuses_unvalidated_inventory() -> None:
    opener = Mock(side_effect=[package_response([], "*"), package_http_error(304, ETag="*")])
    client = GitHubPackagesClient("token", opener=opener)
    assert client.list_versions() == ()
    with pytest.raises(CleanupError):
        client.list_versions()
    assert opener.call_args.args[0].get_header("If-none-match") is None


def test_quota_never_retries_a_delete() -> None:
    opener = Mock(side_effect=package_http_error(429, **{"Retry-After": "2"}))
    with pytest.raises(HttpRequestError) as exc:
        GitHubPackagesClient("token", opener=opener).delete_version(123)
    assert exc.value.status == 429
    assert opener.call_count == 1


def test_ghcr_manifest_retries_transient_reads(monkeypatch: pytest.MonkeyPatch) -> None:
    pauses: list[float] = []
    monkeypatch.setattr("scripts.ghcr_cleanup.sleep", pauses.append, raising=False)
    response = MagicMock(status=200, headers={})
    response.__enter__.return_value = response
    response.read.side_effect = [TimeoutError(), b'{"schemaVersion":2}']
    opener = Mock(side_effect=[urllib.error.URLError(ConnectionResetError()), response, response])
    client = GHCRRegistryClient("token", "actor", opener=opener)
    monkeypatch.setattr(client, "_fetch_bearer", lambda: "bearer")

    assert client.get_manifest(digest("retry")) == {"schemaVersion": 2}
    assert opener.call_count == 3
    assert pauses == [1, 2]


def test_ghcr_manifest_stops_after_three_timeouts(monkeypatch: pytest.MonkeyPatch) -> None:
    pauses: list[float] = []
    monkeypatch.setattr("scripts.ghcr_cleanup.sleep", pauses.append, raising=False)
    opener = Mock(side_effect=TimeoutError())
    client = GHCRRegistryClient("token", "actor", opener=opener)
    monkeypatch.setattr(client, "_fetch_bearer", lambda: "bearer")

    with pytest.raises(CleanupError, match="GHCR registry request failed"):
        client.get_manifest(digest("timeout"))
    assert opener.call_count == 3
    assert pauses == [1, 2]


def test_ghcr_manifest_does_not_retry_forbidden_reads(monkeypatch: pytest.MonkeyPatch) -> None:
    opener = Mock(side_effect=urllib.error.HTTPError("", 403, "forbidden", Message(), None))
    client = GHCRRegistryClient("token", "actor", opener=opener)
    monkeypatch.setattr(client, "_fetch_bearer", lambda: "bearer")

    with pytest.raises(HttpRequestError) as exc:
        client.get_manifest(digest("forbidden"))
    assert exc.value.status == 403
    assert opener.call_count == 1


def test_ghcr_delete_never_retries_timeouts() -> None:
    opener = Mock(side_effect=TimeoutError())
    client = GitHubPackagesClient("token", opener=opener)

    with pytest.raises(CleanupError, match="GitHub Packages API request failed"):
        client.delete_version(123)
    assert opener.call_count == 1
    assert opener.call_args.args[0].get_method() == "DELETE"


def test_ghcr_404_referrers_uses_referrers_tag_fallback() -> None:
    target = digest("r")
    referrer = digest("referrer")
    referrers_tag = f"sha256-{target.split(':', 1)[1]}"

    class BearerResponse:
        status = 200
        headers: dict[str, str] = {}

        def __init__(self, body: bytes) -> None:
            self.body = body

        def __enter__(self) -> BearerResponse:
            return self

        def __exit__(self, *_: object) -> None:
            return None

        def read(self) -> bytes:
            return self.body

    def opener(request: object, timeout: float) -> BearerResponse:
        del timeout
        url = request.full_url  # type: ignore[attr-defined]
        if "/token?" in url:
            return BearerResponse(b'{"token":"bearer"}')
        if "/referrers/" in url:
            raise urllib.error.HTTPError(url, 404, "not found", Message(), None)
        if f"/manifests/{referrers_tag}" in url:
            return BearerResponse(f'{{"manifests":[{{"digest":"{referrer}"}}]}}'.encode())
        raise AssertionError(f"unexpected registry URL: {url}")

    client = GHCRRegistryClient("token", "actor", opener=opener)

    assert client.get_referrers(target) == [{"digest": referrer}]


def test_missing_historical_manifest_is_deletable() -> None:
    root = digest("r")
    child = digest("c")
    latest = version(1, 1, tags=("latest",), image_digest=root)
    stale = version(2, 2, image_digest=digest("stale"))

    class MissingHistoricalRegistry(SnapshotRegistry):
        def get_manifest(self, image_digest: str) -> dict[str, object]:
            if image_digest == stale.digest:
                raise HttpRequestError("missing", status=404)
            return super().get_manifest(image_digest)

    snapshot = _snapshot(
        FakePackages((latest, stale)),
        MissingHistoricalRegistry(root, child),
        retention_count=0,
        protected_digests=frozenset(),
        deployed_digests=frozenset(),
    )

    assert snapshot.safety_complete
    assert [candidate.id for candidate in snapshot.plan.deletion_candidates] == [stale.id]


def test_missing_referenced_manifest_blocks_cleanup() -> None:
    root = digest("r")
    child = digest("c")
    latest = version(1, 1, tags=("latest",), image_digest=root)
    missing_child = version(2, 2, image_digest=child)
    old = version(3, 3, image_digest=digest("old"))

    class MissingChildRegistry(SnapshotRegistry):
        def get_manifest(self, image_digest: str) -> dict[str, object]:
            if image_digest == child:
                raise HttpRequestError("missing", status=404)
            return super().get_manifest(image_digest)

    snapshot = _snapshot(
        FakePackages((latest, missing_child, old)),
        MissingChildRegistry(root, child),
        retention_count=0,
        protected_digests=frozenset(),
        deployed_digests=frozenset(),
    )

    assert not snapshot.safety_complete
    assert "missing referenced manifest" in snapshot.safety_reason
    assert snapshot.plan.deletion_candidates == ()


def test_missing_protected_manifest_blocks_cleanup() -> None:
    missing_root = digest("missing")
    latest = version(1, 1, tags=("latest",), image_digest=missing_root)
    old = version(2, 2, image_digest=digest("old"))

    class MissingProtectedRegistry(SnapshotRegistry):
        def get_manifest(self, image_digest: str) -> dict[str, object]:
            if image_digest == missing_root:
                raise HttpRequestError("missing", status=404)
            return super().get_manifest(image_digest)

    snapshot = _snapshot(
        FakePackages((latest, old)),
        MissingProtectedRegistry(missing_root, digest("child")),
        retention_count=0,
        protected_digests=frozenset(),
        deployed_digests=frozenset(),
    )

    assert not snapshot.safety_complete
    assert "missing protected manifest" in snapshot.safety_reason
    assert snapshot.plan.deletion_candidates == ()


def test_snapshot_protects_nonmoving_tagged_oci_closure() -> None:
    root = digest("tagged-root")
    child = digest("tagged-child")
    tagged = version(1, 1, tags=("v1.0.0",), image_digest=root)
    child_version = version(2, 2, image_digest=child)
    old = version(3, 3, image_digest=digest("old"))

    class TaggedRegistry(SnapshotRegistry):
        def resolve_tag(self, tag: str) -> str | None:
            return None

    snapshot = _snapshot(
        FakePackages((tagged, child_version, old)),
        TaggedRegistry(root, child),
        retention_count=0,
        protected_digests=frozenset(),
        deployed_digests=frozenset(),
    )

    assert snapshot.plan.decision_for(tagged.id).action is DecisionAction.KEEP
    assert snapshot.plan.decision_for(child_version.id).action is DecisionAction.KEEP
    assert [candidate.id for candidate in snapshot.plan.deletion_candidates] == [old.id]


def test_snapshot_uses_registry_tag_digest_and_protects_oci_child() -> None:
    root = digest("r")
    child = digest("c")
    old = version(3, 3, image_digest=digest("o"))
    versions = (
        version(1, 1, tags=("latest",), image_digest=root),
        version(2, 2, image_digest=child),
        old,
    )

    snapshot = _snapshot(
        FakePackages(versions),
        SnapshotRegistry(root, child),
        retention_count=0,
        protected_digests=frozenset(),
        deployed_digests=frozenset(),
    )

    assert snapshot.safety_complete
    assert snapshot.plan.decision_for(2).action is DecisionAction.KEEP
    assert [candidate.id for candidate in snapshot.plan.deletion_candidates] == [3]


class FailingRelationshipRegistry(SnapshotRegistry):
    def get_manifest(self, image_digest: str) -> dict[str, object]:
        raise CleanupError("OCI relationship scan failed")


def test_explicit_protected_root_scans_oci_children_even_when_root_is_not_listed() -> None:
    root = digest("r")
    child = digest("c")
    child_version = version(2, 2, image_digest=child)

    class ExplicitRegistry(SnapshotRegistry):
        def resolve_tag(self, tag: str) -> str | None:
            return None

    snapshot = _snapshot(
        FakePackages((child_version,)),
        ExplicitRegistry(root, child),
        retention_count=0,
        protected_digests=frozenset({root}),
        deployed_digests=frozenset(),
    )

    assert snapshot.safety_complete
    assert snapshot.plan.decision_for(child_version.id).action is DecisionAction.KEEP


class HistoricalRegistry:
    def __init__(self, root: str, child: str, attestation: str, old_root: str) -> None:
        self.root = root
        self.child = child
        self.attestation = attestation
        self.old_root = old_root

    def resolve_tag(self, tag: str) -> str | None:
        return None

    def get_manifest(self, image_digest: str) -> dict[str, object]:
        if image_digest == self.root:
            return {
                "mediaType": "application/vnd.oci.image.index.v1+json",
                "manifests": [{"digest": self.child}],
            }
        if image_digest == self.attestation:
            return {
                "mediaType": "application/vnd.oci.artifact.manifest.v1+json",
                "blobs": [],
                "subject": {"digest": self.root},
            }
        return {
            "mediaType": "application/vnd.oci.artifact.manifest.v1+json",
            "blobs": [],
        }

    def get_referrers(self, image_digest: str) -> list[dict[str, str]]:
        if image_digest == self.root:
            return [{"digest": self.attestation}]
        return []


def test_retained_historical_root_keeps_untagged_oci_closure() -> None:
    root = digest("r")
    child = digest("c")
    attestation = digest("a")
    old_root = digest("o")
    versions = (
        version(1, 10, image_digest=root),
        version(2, 1, image_digest=child),
        version(3, 2, image_digest=attestation),
        version(4, 9, image_digest=old_root),
    )

    snapshot = _snapshot(
        FakePackages(versions),
        HistoricalRegistry(root, child, attestation, old_root),
        retention_count=1,
        protected_digests=frozenset(),
        deployed_digests=frozenset(),
    )

    assert snapshot.safety_complete
    assert [item.digest for item in snapshot.plan.historical_retained] == [root]
    assert snapshot.plan.decision_for(2).action is DecisionAction.KEEP
    assert snapshot.plan.decision_for(3).action is DecisionAction.KEEP
    assert [item.digest for item in snapshot.plan.deletion_candidates] == [old_root]


def test_oci_relationship_failure_skips_deletion_candidates() -> None:
    root = digest("r")
    old = version(2, 2, image_digest=digest("o"))
    versions = (version(1, 1, tags=("latest",), image_digest=root), old)

    snapshot = _snapshot(
        FakePackages(versions),
        FailingRelationshipRegistry(root, digest("c")),
        retention_count=0,
        protected_digests=frozenset(),
        deployed_digests=frozenset(),
    )

    assert not snapshot.safety_complete
    assert snapshot.plan.decision_for(old.id).action is DecisionAction.SKIP
    assert not snapshot.plan.deletion_candidates


class FakeRegistry:
    def __init__(self) -> None:
        self.manifests: dict[str, dict[str, object]] = {
            digest("r"): {
                "mediaType": "application/vnd.oci.image.index.v1+json",
                "manifests": [{"digest": digest("c")}],
            },
            digest("c"): {
                "mediaType": "application/vnd.oci.artifact.manifest.v1+json",
                "blobs": [],
            },
            digest("a"): {
                "mediaType": "application/vnd.oci.artifact.manifest.v1+json",
                "blobs": [],
                "subject": {"digest": digest("r")},
            },
        }
        self.referrers: dict[str, list[dict[str, str]]] = {
            digest("r"): [{"digest": digest("a")}],
            digest("c"): [],
            digest("a"): [],
        }

    def get_manifest(self, image_digest: str) -> dict[str, object]:
        return self.manifests[image_digest]

    def get_referrers(self, image_digest: str) -> list[dict[str, str]]:
        return self.referrers[image_digest]


def test_oci_index_children_and_attestations_are_protected() -> None:
    protected = collect_protected_oci_digests(FakeRegistry(), {digest("r")})

    assert protected == {digest("r"), digest("c"), digest("a")}

    history = [
        version(1, 1, tags=("latest",), image_digest=digest("r")),
        version(2, 2, image_digest=digest("c")),
        version(3, 3, image_digest=digest("a")),
    ]
    plan = classify_versions(history, retention_count=0, related_digests=protected)

    assert plan.decision_for(2).action is DecisionAction.KEEP
    assert plan.decision_for(3).action is DecisionAction.KEEP


def test_oci_limit_counts_distinct_manifests_not_duplicate_edges() -> None:
    roots = {digest("r")}
    assert len(collect_protected_oci_digests(FakeRegistry(), roots, max_objects=3)) == 3
    with pytest.raises(CleanupError, match="exceeded safety limit"):
        collect_protected_oci_digests(FakeRegistry(), roots, max_objects=2)


def test_unknown_oci_manifest_fails_safe() -> None:
    class UnknownRegistry:
        def get_manifest(self, image_digest: str) -> dict[str, object]:
            return {"mediaType": "application/vnd.example.unknown+json"}

        def get_referrers(self, image_digest: str) -> list[dict[str, str]]:
            return []

    with pytest.raises(CleanupError, match="unsupported"):
        collect_protected_oci_digests(UnknownRegistry(), {digest("r")})


def test_deployed_digest_is_protected() -> None:
    deployed = version(1, 1, image_digest=digest("d"))

    plan = classify_versions([deployed], retention_count=0, deployed_digests={deployed.digest})

    assert plan.decision_for(deployed.id).action is DecisionAction.KEEP
    assert "deployed" in plan.decision_for(deployed.id).reason


def test_candidate_revalidation_skips_new_tag() -> None:
    original = version(1, 1, image_digest=digest("x"))
    refreshed = version(1, 1, tags=("latest",), image_digest=original.digest)

    decision = revalidate_candidate(
        original,
        refreshed,
        deletion_digests={original.digest},
        current_tag_digests={original.digest},
        protected_digests=set(),
        related_digests=set(),
        relationships_complete=True,
    )

    assert decision.action is DecisionAction.SKIP
    assert "tagged" in decision.reason or "current" in decision.reason


def test_candidate_revalidation_skips_when_retention_window_changes() -> None:
    original = version(1, 1, image_digest=digest("x"))
    refreshed = version(1, 1, image_digest=original.digest)

    decision = revalidate_candidate(
        original,
        refreshed,
        deletion_digests=set(),
        current_tag_digests=set(),
        protected_digests=set(),
        related_digests=set(),
        relationships_complete=True,
    )

    assert decision.action is DecisionAction.SKIP
    assert "retention" in decision.reason


def test_candidate_revalidation_skips_relationship_failure() -> None:
    original = version(1, 1, image_digest=digest("x"))
    refreshed = version(1, 1, image_digest=original.digest)

    decision = revalidate_candidate(
        original,
        refreshed,
        deletion_digests={original.digest},
        current_tag_digests=set(),
        protected_digests=set(),
        related_digests=set(),
        relationships_complete=False,
        relationship_reason="OCI relationship scan incomplete",
    )

    assert decision.action is DecisionAction.SKIP
    assert decision.reason == "OCI relationship scan incomplete"


def test_deployed_digest_older_than_retention_window_is_retained() -> None:
    deployed = version(1, 1, image_digest=digest("d"))
    history = [deployed, *(version(index, index) for index in range(2, 6))]

    plan = classify_versions(history, retention_count=2, deployed_digests={deployed.digest})

    assert plan.decision_for(deployed.id).action is DecisionAction.KEEP
    assert deployed not in plan.deletion_candidates


def test_rollback_digest_older_than_retention_window_is_retained() -> None:
    rollback = version(1, 1, image_digest=digest("r"))
    history = [rollback, *(version(index, index) for index in range(2, 6))]

    plan = classify_versions(history, retention_count=2, protected_digests={rollback.digest})

    assert plan.decision_for(rollback.id).action is DecisionAction.KEEP
    assert rollback not in plan.deletion_candidates


def cleanup_args(*, deployed_digest: str = "", protected_digests: str = "") -> argparse.Namespace:
    return argparse.Namespace(
        retention_count=0,
        protected_digests=protected_digests,
        deployed_digest=deployed_digest,
        dry_run=False,
        allow_delete=True,
    )


def scheduled_environment(monkeypatch: pytest.MonkeyPatch, *, enabled: str | None) -> None:
    monkeypatch.setenv("GITHUB_ACTIONS", "true")
    monkeypatch.setenv("GITHUB_EVENT_NAME", "schedule")
    monkeypatch.delenv("GHCR_DELETE_CONFIRMATION", raising=False)
    if enabled is None:
        monkeypatch.delenv("GHCR_SCHEDULED_DELETION_ENABLED", raising=False)
    else:
        monkeypatch.setenv("GHCR_SCHEDULED_DELETION_ENABLED", enabled)


def test_scheduled_deletion_is_disabled_by_default(monkeypatch: pytest.MonkeyPatch) -> None:
    scheduled_environment(monkeypatch, enabled=None)

    assert not _authorized_deletion(cleanup_args(), frozenset({digest("d")}))


@pytest.mark.parametrize("value", ["", "false", "TRUE ", "yes", "1"])
def test_scheduled_deletion_requires_exact_enablement(
    monkeypatch: pytest.MonkeyPatch, value: str
) -> None:
    scheduled_environment(monkeypatch, enabled=value)

    assert not _authorized_deletion(cleanup_args(), frozenset({digest("d")}))


def test_enabled_scheduled_deletion_is_authorized_with_deployed_digest(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    scheduled_environment(monkeypatch, enabled="true")

    assert _authorized_deletion(cleanup_args(), frozenset({digest("d")}))


def test_enabled_scheduled_deletion_without_deployed_digest_stays_report_only(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    scheduled_environment(monkeypatch, enabled="true")

    assert not _authorized_deletion(cleanup_args(), frozenset())


@pytest.mark.parametrize("value", ["TRUE", "True", " true"])
def test_scheduled_deletion_enablement_is_case_and_space_sensitive(
    monkeypatch: pytest.MonkeyPatch, value: str
) -> None:
    scheduled_environment(monkeypatch, enabled=value)

    assert not _authorized_deletion(cleanup_args(), frozenset({digest("d")}))


@pytest.mark.parametrize("event_name", ["push", "workflow_run", "repository_dispatch", ""])
def test_other_events_never_authorize_deletion(
    monkeypatch: pytest.MonkeyPatch, event_name: str
) -> None:
    scheduled_environment(monkeypatch, enabled="true")
    monkeypatch.setenv("GITHUB_EVENT_NAME", event_name)
    monkeypatch.setenv("GHCR_DELETE_CONFIRMATION", "DELETE_GHCR_HISTORY")

    assert not _authorized_deletion(cleanup_args(), frozenset({digest("d")}))


def test_scheduled_deletion_requires_github_actions(monkeypatch: pytest.MonkeyPatch) -> None:
    scheduled_environment(monkeypatch, enabled="true")
    monkeypatch.delenv("GITHUB_ACTIONS")

    assert not _authorized_deletion(cleanup_args(), frozenset({digest("d")}))


def test_scheduled_deletion_requires_allow_delete_flag(monkeypatch: pytest.MonkeyPatch) -> None:
    scheduled_environment(monkeypatch, enabled="true")
    args = cleanup_args()
    args.allow_delete = False

    assert not _authorized_deletion(args, frozenset({digest("d")}))


def test_scheduled_run_ignores_manual_confirmation_without_enablement(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    scheduled_environment(monkeypatch, enabled=None)
    monkeypatch.setenv("GHCR_DELETE_CONFIRMATION", "DELETE_GHCR_HISTORY")

    assert not _authorized_deletion(cleanup_args(), frozenset({digest("d")}))


def test_manual_confirmed_deletion_remains_available(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("GITHUB_ACTIONS", "true")
    monkeypatch.setenv("GITHUB_EVENT_NAME", "workflow_dispatch")
    monkeypatch.setenv("GHCR_DELETE_CONFIRMATION", "DELETE_GHCR_HISTORY")
    monkeypatch.delenv("GHCR_SCHEDULED_DELETION_ENABLED", raising=False)

    assert _authorized_deletion(cleanup_args(), frozenset())


def test_workflow_concatenated_digest_sources_parse_as_one_set() -> None:
    manual = digest("m")
    configured = digest("v")

    assert parse_digest_values(f" {manual} {configured}, ") == frozenset({manual, configured})
    assert parse_digest_values(" ") == frozenset()
    with pytest.raises(CleanupError):
        parse_digest_values(f" {manual} not-a-digest")


@pytest.mark.parametrize(
    "field",
    ["deployed_digest", "protected_digests"],
)
def test_malformed_configured_digest_fails_safe_before_registry_access(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], field: str
) -> None:
    scheduled_environment(monkeypatch, enabled="true")

    def unexpected_client(*_: object, **__: object) -> None:
        raise AssertionError("registry must not be contacted with invalid protection config")

    monkeypatch.setattr("scripts.ghcr_cleanup.GitHubPackagesClient", unexpected_client)
    monkeypatch.setattr("scripts.ghcr_cleanup.GHCRRegistryClient", unexpected_client)

    result = run(cleanup_args(**{field: "sha256:not-a-digest"}))

    assert result == 1
    assert "deleted versions: 0" in capsys.readouterr().out


def scheduled_run_fakes(
    monkeypatch: pytest.MonkeyPatch,
    versions: tuple[PackageVersion, ...],
    deleted: list[int],
    *,
    file_deployed: frozenset[str] = frozenset(),
    latest: str | None = None,
    leftover_beta: str | None = None,
) -> None:
    # The registry still answers the leftover :beta tag after D-310, but beta is no channel.
    registry_tags = {"latest": latest, "beta": leftover_beta}

    def snapshot(*args: object) -> Snapshot:
        deployed = args[4]
        assert isinstance(deployed, frozenset)
        return Snapshot(
            versions=versions,
            plan=classify_versions(versions, retention_count=0, deployed_digests=deployed),
            # Match FakeRegistry, as the real snapshot resolves latest from the registry;
            # otherwise the per-delete guard reports "package state changed".
            current_tag_digests=frozenset({latest} if latest else ()),
            protected_digests=frozenset(),
            deployed_digests=deployed,
            related_digests=frozenset(),
            relationships_complete=True,
            safety_complete=True,
            safety_reason="",
            oci_report=OCIReport(
                {}, {}, frozenset(item.digest for item in versions if item.digest)
            ),
        )

    class FakePackages:
        def __init__(self, *_: object, **__: object) -> None:
            pass

        def list_versions(self) -> tuple[PackageVersion, ...]:
            return versions

        def get_protection_config(self) -> ProtectionConfig:
            return ProtectionConfig(deployed_digests=file_deployed, protected_digests=frozenset())

        def delete_version(self, version_id: int) -> None:
            deleted.append(version_id)

    class FakeRegistry:
        def __init__(self, *_: object, **__: object) -> None:
            pass

        def resolve_tag(self, tag: str) -> str | None:
            return registry_tags.get(tag)

    monkeypatch.setattr("scripts.ghcr_cleanup.GitHubPackagesClient", FakePackages)
    monkeypatch.setattr("scripts.ghcr_cleanup.GHCRRegistryClient", FakeRegistry)
    monkeypatch.setattr("scripts.ghcr_cleanup._snapshot", snapshot)


def test_enabled_scheduled_run_deletes_only_unprotected_history(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    deployed = version(1, 1, image_digest=digest("d"))
    old = version(2, 2)
    deleted: list[int] = []
    scheduled_environment(monkeypatch, enabled="true")
    scheduled_run_fakes(
        monkeypatch, (deployed, old), deleted, file_deployed=frozenset({deployed.digest})
    )

    result = run(cleanup_args())

    output = capsys.readouterr().out
    assert result == 0
    assert deleted == [old.id]
    assert "execution mode: destructive" in output
    assert "scheduled deletion enabled: true" in output
    assert f"configured deployed digests: {deployed.digest}" in output
    assert "configured protected digests: none" in output


def test_enabled_scheduled_run_without_deployed_digest_reports_why_it_is_dry_run(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    old = version(2, 2)
    deleted: list[int] = []
    scheduled_environment(monkeypatch, enabled="true")
    scheduled_run_fakes(monkeypatch, (old,), deleted)

    result = run(cleanup_args(deployed_digest=""))

    output = capsys.readouterr().out
    assert result == 0
    assert deleted == []
    assert "execution mode: dry-run" in output
    assert "scheduled deletion enabled: true" in output
    assert "no latest tag and no deployed digest configured; running report-only" in output


def test_enabled_scheduled_run_treats_only_current_latest_as_deployed(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    # Production pulls :latest, so an empty protection file still lets the weekly run delete.
    # The package list carries the tags too, as the real snapshot requires. The leftover :beta
    # image stays for its tag but is no longer a deployed digest (D-310).
    latest = version(1, 1, tags=("latest",), image_digest=digest("l"))
    leftover = version(2, 2, tags=("beta",), image_digest=digest("b"))
    old = version(3, 3)
    deleted: list[int] = []
    scheduled_environment(monkeypatch, enabled="true")
    scheduled_run_fakes(
        monkeypatch,
        (latest, leftover, old),
        deleted,
        latest=latest.digest,
        leftover_beta=leftover.digest,
    )

    result = run(cleanup_args())

    output = capsys.readouterr().out
    assert result == 0
    assert deleted == [old.id]
    assert "execution mode: destructive" in output
    assert f"configured deployed digests: {latest.digest}\n" in output


def test_enabled_scheduled_run_with_only_a_leftover_beta_tag_stays_report_only(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    # Only the leftover :beta tag exists: no :latest, no :nightly and nothing configured as
    # deployed. Beta never counts as deployed (D-310), so eligible history is only reported.
    leftover = version(1, 1, tags=("beta",), image_digest=digest("b"))
    old = version(2, 2)
    deleted: list[int] = []
    scheduled_environment(monkeypatch, enabled="true")
    scheduled_run_fakes(monkeypatch, (leftover, old), deleted, leftover_beta=leftover.digest)

    result = run(cleanup_args())

    output = capsys.readouterr().out
    assert result == 0
    assert deleted == []
    assert "execution mode: dry-run" in output
    assert "deletion candidates: 1" in output
    assert "configured deployed digests: none" in output
    assert "no latest tag and no deployed digest configured; running report-only" in output


def test_destructive_run_revalidates_each_candidate(monkeypatch: pytest.MonkeyPatch) -> None:
    first = version(1, 1)
    second = version(2, 2)
    versions = (first, second)
    initial = Snapshot(
        versions=versions,
        plan=classify_versions(versions, retention_count=0),
        current_tag_digests=frozenset(),
        protected_digests=frozenset(),
        deployed_digests=frozenset(),
        related_digests=frozenset(),
        relationships_complete=True,
        safety_complete=True,
        safety_reason="",
        oci_report=OCIReport({}, {}, frozenset(item.digest for item in versions)),
    )
    mutated_plan = classify_versions(
        versions,
        retention_count=0,
        related_digests={second.digest},
    )
    mutated = Snapshot(
        versions=versions,
        plan=mutated_plan,
        current_tag_digests=frozenset(),
        protected_digests=frozenset(),
        deployed_digests=frozenset(),
        related_digests=frozenset({second.digest}),
        relationships_complete=True,
        safety_complete=True,
        safety_reason="",
        oci_report=OCIReport({}, {}, frozenset(item.digest for item in versions)),
    )
    snapshots = iter((initial, initial, mutated))
    snapshot_calls = 0
    deleted: list[int] = []

    class FakePackages:
        def __init__(self, *_: object, **__: object) -> None:
            pass

        def list_versions(self) -> tuple[PackageVersion, ...]:
            return versions

        def get_protection_config(self) -> ProtectionConfig:
            return ProtectionConfig(deployed_digests=frozenset(), protected_digests=frozenset())

        def delete_version(self, version_id: int) -> None:
            deleted.append(version_id)

    class FakeRegistry:
        def __init__(self, *_: object, **__: object) -> None:
            pass

        def resolve_tag(self, tag: str) -> str | None:
            return None

    def fake_snapshot(*_: object) -> Snapshot:
        nonlocal snapshot_calls
        snapshot_calls += 1
        return next(snapshots)

    monkeypatch.setattr("scripts.ghcr_cleanup.GitHubPackagesClient", FakePackages)
    monkeypatch.setattr("scripts.ghcr_cleanup.GHCRRegistryClient", FakeRegistry)
    monkeypatch.setattr("scripts.ghcr_cleanup._snapshot", fake_snapshot)
    monkeypatch.setattr("scripts.ghcr_cleanup._authorized_deletion", lambda *_: True)

    result = run(
        argparse.Namespace(
            retention_count=0,
            protected_digests="",
            deployed_digest="",
            dry_run=False,
            allow_delete=True,
        )
    )

    assert result == 0
    assert snapshot_calls == 3
    assert deleted == [first.id]


def test_dry_run_output_is_explicit() -> None:
    candidate = version(1, 1)
    plan = classify_versions([candidate], retention_count=0)

    output = format_decision(plan.decision_for(candidate.id), suffix="dry-run")

    assert output.startswith("DELETE")
    assert "dry-run" in output
    assert candidate.digest in output


def test_workflow_contract_is_manual_or_scheduled_dry_run_with_explicit_delete_gate() -> None:
    workflow = (ROOT / ".github" / "workflows" / "cleanup-container-images.yml").read_text(
        encoding="utf-8"
    )

    assert "workflow_dispatch:" in workflow
    assert 'cron: "17 3 * * 0"' in workflow
    assert 'default: "0"' in workflow
    assert "inputs.retention_count || '0'" in workflow
    assert "GHCR_SCHEDULED_DELETION_ENABLED: ${{ vars.GHCR_SCHEDULED_DELETION_ENABLED }}" in workflow
    # Durable protection is re-read from the committed file before each delete, not job env.
    assert "vars.GHCR_DEPLOYED_DIGESTS" not in workflow
    assert "vars.GHCR_PROTECTED_DIGESTS" not in workflow
    assert '"$GITHUB_EVENT_NAME" == "schedule"' in workflow
    assert '"$GHCR_SCHEDULED_DELETION_ENABLED" == "true"' in workflow
    assert "secrets." not in workflow
    assert "persist-credentials: false" in workflow
    assert "default: true" in workflow
    assert "DELETE_GHCR_HISTORY" in workflow
    assert '"$GITHUB_EVENT_NAME" == "workflow_dispatch"' in workflow
    assert "args+=(--dry-run)" in workflow
    assert "GITHUB_TOKEN: ${{ github.token }}" in workflow
    assert "packages: none" in workflow
    assert "packages: write" in workflow
    assert "contents: write" not in workflow
    assert "DELETE" in workflow or "--allow-delete" in workflow


def test_committed_protection_file_is_valid() -> None:
    text = (ROOT / ".github" / "ghcr-protection.json").read_text(encoding="utf-8")
    parse_protection_config(text)


def test_protection_config_accepts_empty_lists() -> None:
    config = parse_protection_config('{"deployed_digests": [], "protected_digests": []}')

    assert config.deployed_digests == frozenset()
    assert config.protected_digests == frozenset()


def test_protection_config_parses_and_normalizes_digests() -> None:
    deployed = digest("d")
    protected = digest("p")

    config = parse_protection_config(
        '{"deployed_digests": ["ghcr.io/dahokeypokey/psl@' + deployed.upper().replace("SHA256", "sha256")
        + '"], "protected_digests": ["' + protected + '"]}'
    )

    assert config.deployed_digests == frozenset({deployed})
    assert config.protected_digests == frozenset({protected})


@pytest.mark.parametrize(
    "text",
    [
        "not json",
        "[]",
        '{"deployed_digests": []}',
        '{"deployed_digests": [], "protected_digests": [], "extra": []}',
        '{"deployed_digests": "sha256:abc", "protected_digests": []}',
        '{"deployed_digests": [1], "protected_digests": []}',
        '{"deployed_digests": ["sha256:not-a-digest"], "protected_digests": []}',
    ],
)
def test_malformed_protection_config_fails_safe(text: str) -> None:
    with pytest.raises(CleanupError):
        parse_protection_config(text)


def test_packages_client_reads_protection_file_from_main() -> None:
    deployed = digest("d")
    requested: list[str] = []
    payload = {
        "encoding": "base64",
        "content": base64.b64encode(
            ('{"deployed_digests": ["' + deployed + '"], "protected_digests": []}').encode()
        ).decode(),
    }

    class ContentsResponse:
        status = 200
        headers: dict[str, str] = {}

        def __enter__(self) -> ContentsResponse:
            return self

        def __exit__(self, *_: object) -> None:
            return None

        def read(self) -> bytes:
            return json.dumps(payload).encode()

    def opener(request: object, timeout: float) -> ContentsResponse:
        del timeout
        requested.append(request.full_url)  # type: ignore[attr-defined]
        return ContentsResponse()

    client = GitHubPackagesClient("token", opener=opener, repository="DaHokeyPokey/PSL")

    config = client.get_protection_config()

    assert config.deployed_digests == frozenset({deployed})
    assert requested == [
        "https://api.github.com/repos/DaHokeyPokey/PSL/contents/.github/ghcr-protection.json?ref=main"
    ]


class MutableRegistry:
    """Registry fake whose manifests disappear when their package version is deleted."""

    def __init__(
        self,
        manifests: dict[str, dict[str, object]],
        referrers: dict[str, list[str]],
    ) -> None:
        self.manifests = manifests
        self.referrers = referrers
        self.tags: dict[str, str] = {}

    def resolve_tag(self, tag: str) -> str | None:
        return self.tags.get(tag)

    def get_manifest(self, image_digest: str) -> dict[str, object]:
        if image_digest not in self.manifests:
            raise HttpRequestError("manifest missing", 404)
        return self.manifests[image_digest]

    def get_referrers(self, image_digest: str) -> list[dict[str, str]]:
        if image_digest not in self.manifests:
            raise HttpRequestError("manifest missing", 404)
        return [{"digest": item} for item in self.referrers.get(image_digest, [])]


class MutablePackages:
    def __init__(
        self,
        versions: list[PackageVersion],
        registry: MutableRegistry,
        protection: list[ProtectionConfig | CleanupError],
    ) -> None:
        self.versions = versions
        self.registry = registry
        self.protection = protection
        self.deleted: list[int] = []

    def list_versions(self) -> tuple[PackageVersion, ...]:
        return tuple(self.versions)

    def get_version(self, version_id: int) -> PackageVersion:
        match = next((item for item in self.versions if item.id == version_id), None)
        if match is None:
            raise HttpRequestError("GitHub Packages API request failed (404)", 404)
        return match

    def get_protection_config(self) -> ProtectionConfig:
        result = self.protection[0] if len(self.protection) == 1 else self.protection.pop(0)
        if isinstance(result, CleanupError):
            raise result
        return result

    def delete_version(self, version_id: int) -> None:
        target = next(item for item in self.versions if item.id == version_id)
        self.versions.remove(target)
        self.registry.manifests.pop(target.digest, None)
        self.deleted.append(version_id)


def artifact_manifest(subject: str | None = None) -> dict[str, object]:
    manifest: dict[str, object] = {
        "mediaType": "application/vnd.oci.artifact.manifest.v1+json",
        "blobs": [],
    }
    if subject is not None:
        manifest["subject"] = {"digest": subject}
    return manifest


def test_large_inventory_scans_all_versions_and_unlisted_dependencies() -> None:
    versions = tuple(version(i, 1, image_digest=digest(str(i))) for i in range(1, 1660))
    registry = MutableRegistry({v.digest: artifact_manifest() for v in versions}, {})
    deployed, rollback, child = versions[:3]
    referrer = digest("unlisted")
    registry.referrers[deployed.digest] = [referrer]
    registry.manifests[referrer] = {
        "mediaType": "application/vnd.oci.image.index.v1+json",
        "manifests": [{"digest": child.digest}],
    }

    snapshot = _snapshot(
        FakePackages(versions),
        registry,
        0,
        frozenset({rollback.digest}),
        frozenset({deployed.digest}),
    )

    assert snapshot.safety_complete
    assert len(snapshot.oci_report.scanned_manifests) == 1660
    assert set(snapshot.plan.deletion_candidates) == set(versions[3:])


def historical_closure_fixture(
    monkeypatch: pytest.MonkeyPatch,
    protection: list[ProtectionConfig | CleanupError],
    *,
    second_old_root: bool = False,
) -> tuple[MutablePackages, dict[str, PackageVersion]]:
    """Newest root kept (N=1), deployed digest kept, old index + child + attestation deletable.

    The old index's child and attestation are newer than the index itself, so newest-first
    per-record deletion would remove the child before its parent index.
    """
    newest = version(1, 20, image_digest=digest("n"))
    old_index = version(2, 10, image_digest=digest("i"))
    child = version(3, 12, image_digest=digest("c"))
    attestation = version(4, 11, image_digest=digest("a"))
    deployed = version(5, 5, image_digest=digest("d"))
    registry = MutableRegistry(
        manifests={
            newest.digest: artifact_manifest(),
            old_index.digest: {
                "mediaType": "application/vnd.oci.image.index.v1+json",
                "manifests": [{"digest": child.digest}],
            },
            child.digest: artifact_manifest(),
            attestation.digest: artifact_manifest(subject=old_index.digest),
            deployed.digest: artifact_manifest(),
        },
        referrers={old_index.digest: [attestation.digest]},
    )
    packages = MutablePackages(
        [newest, old_index, child, attestation, deployed], registry, protection
    )
    monkeypatch.setattr("scripts.ghcr_cleanup.GitHubPackagesClient", lambda *_, **__: packages)
    monkeypatch.setattr("scripts.ghcr_cleanup.GHCRRegistryClient", lambda *_, **__: registry)
    scheduled_environment(monkeypatch, enabled="true")
    named = {
        "newest": newest,
        "old_index": old_index,
        "child": child,
        "attestation": attestation,
        "deployed": deployed,
    }
    if second_old_root:
        old_root = version(6, 3, image_digest=digest("o"))
        registry.manifests[old_root.digest] = artifact_manifest()
        packages.versions.append(old_root)
        named["old_root"] = old_root
    return packages, named


def delete_then(
    monkeypatch: pytest.MonkeyPatch,
    packages: MutablePackages,
    after_id: int,
    action: Callable[[], None],
) -> None:
    """Run ``action`` right after the version ``after_id`` is deleted."""
    delete_version = packages.delete_version

    def delete_and_mutate(version_id: int) -> None:
        delete_version(version_id)
        if version_id == after_id:
            action()

    monkeypatch.setattr(packages, "delete_version", delete_and_mutate)


def file_protection(
    *, deployed: Iterable[str] = (), protected: Iterable[str] = ()
) -> ProtectionConfig:
    return ProtectionConfig(
        deployed_digests=frozenset(deployed), protected_digests=frozenset(protected)
    )


def retention_one_args() -> argparse.Namespace:
    args = cleanup_args()
    args.retention_count = 1
    return args


def test_zero_history_groups_oldest_first_still_delete_the_parent_first(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    packages, named = historical_closure_fixture(monkeypatch, [], second_old_root=True)
    packages.protection.append(file_protection(deployed={named["deployed"].digest}))

    assert run(cleanup_args()) == 0
    assert packages.deleted[:2] == [named["old_root"].id, named["old_index"].id]
    assert packages.deleted[-1] == named["newest"].id
    assert named["deployed"].id not in packages.deleted


@pytest.mark.parametrize(
    ("status", "headers", "delay"),
    [
        (403, {"X-RateLimit-Remaining": "0", "X-RateLimit-Reset": "1010"}, 11),
        (429, {"Retry-After": "4"}, 4),
    ],
)
def test_quota_wait_rechecks_protection_before_delete(
    monkeypatch: pytest.MonkeyPatch, status: int, headers: dict[str, str], delay: int,
) -> None:
    packages, named = historical_closure_fixture(monkeypatch, [])
    deployed = {named["deployed"].digest}
    packages.protection.append(file_protection(deployed=deployed))
    client = GitHubPackagesClient("token", opener=Mock(side_effect=package_http_error(status, **headers)))
    pauses: list[float] = []

    def wait(seconds: float) -> None:
        pauses.append(seconds)
        packages.protection[0] = file_protection(deployed=deployed, protected={named["old_index"].digest})

    def exhaust_quota() -> None:
        client.list_versions()

    monkeypatch.setattr("scripts.ghcr_cleanup.time", lambda: 1000, raising=False)
    monkeypatch.setattr("scripts.ghcr_cleanup.sleep", wait)
    mutate_before_call(monkeypatch, packages, "list_versions", 3, exhaust_quota)
    assert run(retention_one_args()) == 0
    assert pauses == [delay]
    assert packages.deleted == []


@pytest.mark.parametrize("headers", [{}, {"Retry-After": "invalid"}, {"Retry-After": "20000"}])
def test_quota_does_not_wait_on_ambiguous_or_over_budget_errors(
    monkeypatch: pytest.MonkeyPatch, headers: dict[str, str],
) -> None:
    packages, named = historical_closure_fixture(monkeypatch, [])
    packages.protection.append(file_protection(deployed={named["deployed"].digest}))
    client = GitHubPackagesClient("token", opener=Mock(side_effect=package_http_error(403, **headers)))
    pauses: list[float] = []
    monkeypatch.setattr("scripts.ghcr_cleanup.sleep", pauses.append)

    def fail_read() -> None:
        client.list_versions()

    mutate_before_call(monkeypatch, packages, "list_versions", 3, fail_read)
    assert run(retention_one_args()) == 1
    assert pauses == []
    assert packages.deleted == []


def test_destructive_run_deletes_whole_oci_closure_parent_first(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    packages: MutablePackages
    packages, named = historical_closure_fixture(monkeypatch, [])
    packages.protection.append(file_protection(deployed={named["deployed"].digest}))

    result = run(retention_one_args())

    assert result == 0
    group_ids = {named["old_index"].id, named["child"].id, named["attestation"].id}
    assert set(packages.deleted) == group_ids
    assert packages.deleted[0] == named["old_index"].id

    after = _snapshot(
        packages,
        packages.registry,
        1,
        frozenset(),
        frozenset({named["deployed"].digest}),
    )
    assert after.safety_complete
    assert after.plan.deletion_candidates == ()
    assert {item.id for item in after.versions} == {named["newest"].id, named["deployed"].id}


@pytest.mark.parametrize("dry_run", [True, False])
def test_incomplete_scan_fails_run_without_deleting(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], dry_run: bool
) -> None:
    packages, named = historical_closure_fixture(monkeypatch, [])
    packages.protection.append(file_protection(deployed={named["deployed"].digest}))
    args = cleanup_args()
    args.dry_run = dry_run

    def fail_scan(_: str) -> None:
        raise CleanupError("OCI relationship scan exceeded safety limit")

    monkeypatch.setattr(packages.registry, "get_referrers", fail_scan)
    assert run(args) == 1
    assert packages.deleted == []
    output = capsys.readouterr().out
    assert "OCI relationship scan exceeded safety limit" in output
    assert "deleted versions: 0" in output


def test_protection_update_after_initial_scan_prevents_deletion(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    packages, named = historical_closure_fixture(monkeypatch, [])
    deployed = named["deployed"].digest
    packages.protection.extend(
        [
            file_protection(deployed={deployed}),
            file_protection(deployed={deployed}, protected={named["old_index"].digest}),
        ]
    )

    result = run(retention_one_args())

    assert result == 0
    assert packages.deleted == []
    assert "became explicitly protected" in capsys.readouterr().out


def test_protection_member_change_skips_whole_group(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    packages, named = historical_closure_fixture(monkeypatch, [])
    deployed = named["deployed"].digest
    packages.protection.extend(
        [
            file_protection(deployed={deployed}),
            file_protection(deployed={deployed}, protected={named["child"].digest}),
        ]
    )

    result = run(retention_one_args())

    assert result == 0
    assert packages.deleted == []
    assert "SKIP" in capsys.readouterr().out


def test_protection_refresh_failure_prevents_deletion(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    packages, named = historical_closure_fixture(monkeypatch, [])
    packages.protection.extend(
        [
            file_protection(deployed={named["deployed"].digest}),
            CleanupError("protection file request failed"),
        ]
    )

    result = run(retention_one_args())

    assert packages.deleted == []
    assert result == 1
    assert "protection file request failed" in capsys.readouterr().out


def test_protection_refresh_removing_deployed_digest_stops_scheduled_deletion(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    packages, named = historical_closure_fixture(monkeypatch, [])
    packages.protection.extend(
        [file_protection(deployed={named["deployed"].digest}), file_protection()]
    )

    run(retention_one_args())

    assert packages.deleted == []


def test_unlisted_nightly_tag_blocks_deletion(monkeypatch: pytest.MonkeyPatch) -> None:
    packages, named = historical_closure_fixture(monkeypatch, [file_protection()])
    packages.registry.tags["nightly"] = named["old_index"].digest

    snapshot = _snapshot(packages, packages.registry, 0, frozenset(), frozenset())

    assert not snapshot.safety_complete
    assert "nightly tag metadata does not match registry digest" in snapshot.safety_reason
    assert not snapshot.plan.deletion_candidates


def test_nightly_alone_cannot_authorize_scheduled_deletion(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    packages, named = historical_closure_fixture(monkeypatch, [file_protection()])
    nightly = replace(named["old_index"], tags=("nightly",))
    replace_version(packages, nightly)
    packages.registry.tags["nightly"] = nightly.digest

    assert run(cleanup_args()) == 0

    output = capsys.readouterr().out
    assert "execution mode: dry-run" in output
    assert "configured deployed digests: none" in output
    assert packages.deleted == []


def test_scheduled_run_keeps_initial_nightly_and_its_oci_graph_when_tag_disappears(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    packages, named = historical_closure_fixture(monkeypatch, [], second_old_root=True)
    packages.protection.append(file_protection(deployed={named["deployed"].digest}))
    # The registry drops the tag after its first lookup, before the package snapshot.
    packages.registry.tags["nightly"] = named["old_index"].digest
    monkeypatch.setattr(
        packages.registry, "resolve_tag", lambda tag: packages.registry.tags.pop(tag, None)
    )

    assert run(retention_one_args()) == 0
    assert packages.deleted == [named["old_root"].id]


def test_scheduled_run_with_empty_protection_file_deletes_behind_current_tags(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # The latest digest found at start authorizes every refresh, revalidation and guard.
    packages, named = historical_closure_fixture(monkeypatch, [file_protection()])
    for tag, name in (("latest", "newest"), ("nightly", "deployed")):
        item = named[name]
        replace_version(
            packages,
            PackageVersion(
                id=item.id,
                digest=item.digest,
                tags=(tag,),
                created_at=item.created_at,
                metadata_complete=True,
            ),
        )
        packages.registry.tags[tag] = item.digest

    result = run(cleanup_args())

    assert result == 0
    group_ids = {named["old_index"].id, named["child"].id, named["attestation"].id}
    assert set(packages.deleted) == group_ids
    assert {item.id for item in packages.versions} == {named["newest"].id, named["deployed"].id}


@pytest.mark.parametrize(
    "registry_change",
    [
        pytest.param({"nightly": None}, id="nightly-lookup-404-while-listed"),
        pytest.param({"nightly": "newest"}, id="two-tags-on-one-unexpected-digest"),
        pytest.param({"nightly": "newest", "latest": "deployed"}, id="channels-swapped"),
    ],
)
def test_member_guard_stops_when_a_channel_lookup_disagrees_with_its_listed_version(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    registry_change: dict[str, str | None],
) -> None:
    # Preflight and the package list agree on nightly -> deployed and latest -> newest.
    packages, named = historical_closure_fixture(monkeypatch, [file_protection()])
    for tag, name in (("latest", "newest"), ("nightly", "deployed")):
        replace_version(packages, replace(named[name], tags=(tag,)))
        packages.registry.tags[tag] = named[name].digest

    def change_registry_only() -> None:
        for tag, name in registry_change.items():
            if name is None:
                packages.registry.tags.pop(tag)
            else:
                packages.registry.tags[tag] = named[name].digest

    # Only the member guard sees the registry disagree with the unchanged package list.
    mutate_before_call(monkeypatch, packages, "list_versions", 3, change_registry_only)

    result = run(cleanup_args())

    assert result == 1
    assert packages.deleted == []
    assert "tag metadata does not match registry digest" in capsys.readouterr().out


def test_failed_delete_inside_group_stops_the_run(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    packages, named = historical_closure_fixture(monkeypatch, [])
    packages.protection.append(file_protection(deployed={named["deployed"].digest}))
    delete_version = packages.delete_version

    def flaky_delete(version_id: int) -> None:
        if version_id == named["child"].id:
            raise HttpRequestError("GitHub Packages API request failed (500)", 500)
        delete_version(version_id)

    monkeypatch.setattr(packages, "delete_version", flaky_delete)

    result = run(retention_one_args())

    output = capsys.readouterr().out
    assert result == 1
    assert packages.deleted == [named["old_index"].id]
    assert "group deletion interrupted" in output


def test_initial_protection_file_failure_fails_safe_before_snapshot(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    packages, _ = historical_closure_fixture(
        monkeypatch, [CleanupError("protected digest metadata is invalid")]
    )

    result = run(retention_one_args())

    assert result == 1
    assert packages.deleted == []
    assert "deleted versions: 0" in capsys.readouterr().out


def test_protection_change_between_member_deletions_keeps_later_members(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    packages, named = historical_closure_fixture(monkeypatch, [])
    deployed = named["deployed"].digest
    packages.protection.append(file_protection(deployed={deployed}))
    delete_then(
        monkeypatch,
        packages,
        named["old_index"].id,
        lambda: packages.protection.__setitem__(
            0, file_protection(deployed={deployed}, protected={named["child"].digest})
        ),
    )

    result = run(retention_one_args())

    output = capsys.readouterr().out
    assert result == 0
    assert packages.deleted == [named["old_index"].id]
    assert {named["child"].id, named["attestation"].id} <= {
        item.id for item in packages.versions
    }
    assert "became explicitly protected" in output


def test_member_tagged_between_deletions_is_kept(monkeypatch: pytest.MonkeyPatch) -> None:
    packages, named = historical_closure_fixture(monkeypatch, [])
    packages.protection.append(file_protection(deployed={named["deployed"].digest}))
    child = named["child"]

    def tag_child() -> None:
        index = packages.versions.index(child)
        packages.versions[index] = PackageVersion(
            id=child.id,
            digest=child.digest,
            tags=("v1.2.3",),
            created_at=child.created_at,
            metadata_complete=True,
        )

    delete_then(monkeypatch, packages, named["old_index"].id, tag_child)

    run(retention_one_args())

    assert packages.deleted == [named["old_index"].id]


def replace_version(packages: MutablePackages, replacement: PackageVersion) -> None:
    index = next(i for i, item in enumerate(packages.versions) if item.id == replacement.id)
    packages.versions[index] = replacement


def test_other_version_tagged_between_deletions_protects_its_closure(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    packages, named = historical_closure_fixture(monkeypatch, [])
    packages.protection.append(file_protection(deployed={named["deployed"].digest}))
    attestation = named["attestation"]
    # The attestation's subject is the old index, whose closure contains the child.
    delete_then(
        monkeypatch,
        packages,
        named["old_index"].id,
        lambda: replace_version(
            packages,
            PackageVersion(
                id=attestation.id,
                digest=attestation.digest,
                tags=("v1.2.3",),
                created_at=attestation.created_at,
                metadata_complete=True,
            ),
        ),
    )

    run(retention_one_args())

    remaining = {item.id for item in packages.versions}
    assert packages.deleted == [named["old_index"].id]
    assert {named["child"].id, attestation.id} <= remaining
    assert "required by protected OCI object" in capsys.readouterr().out


def test_unscanned_tagged_version_between_deletions_stops_group(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    packages, named = historical_closure_fixture(monkeypatch, [])
    packages.protection.append(file_protection(deployed={named["deployed"].digest}))
    new_tagged = version(9, 21, tags=("v2.0.0",), image_digest=digest("t"))
    delete_then(
        monkeypatch,
        packages,
        named["old_index"].id,
        lambda: packages.versions.append(new_tagged),
    )

    run(retention_one_args())

    assert packages.deleted == [named["old_index"].id]
    assert "appeared after group revalidation" in capsys.readouterr().out


def test_new_untagged_root_referencing_next_member_stops_group(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    packages, named = historical_closure_fixture(monkeypatch, [])
    packages.protection.append(file_protection(deployed={named["deployed"].digest}))
    # A concurrent publish pushes an untagged index that reuses the child manifest
    # before any moving tag points at it.
    new_index = version(9, 21, image_digest=digest("x"))

    def publish_untagged_index() -> None:
        packages.registry.manifests[new_index.digest] = {
            "mediaType": "application/vnd.oci.image.index.v1+json",
            "manifests": [{"digest": named["child"].digest}],
        }
        packages.versions.append(new_index)

    delete_then(monkeypatch, packages, named["old_index"].id, publish_untagged_index)

    run(retention_one_args())

    remaining = {item.id for item in packages.versions}
    assert packages.deleted == [named["old_index"].id]
    assert {named["child"].id, named["attestation"].id} <= remaining
    assert "appeared after group revalidation" in capsys.readouterr().out


def test_new_unrelated_untagged_version_stops_group(monkeypatch: pytest.MonkeyPatch) -> None:
    packages, named = historical_closure_fixture(monkeypatch, [])
    packages.protection.append(file_protection(deployed={named["deployed"].digest}))
    unrelated = version(9, 21, image_digest=digest("u"))

    def publish_unrelated() -> None:
        packages.registry.manifests[unrelated.digest] = artifact_manifest()
        packages.versions.append(unrelated)

    delete_then(monkeypatch, packages, named["old_index"].id, publish_unrelated)

    run(retention_one_args())

    assert packages.deleted == [named["old_index"].id]


def test_ambiguous_version_between_deletions_stops_group(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    packages, named = historical_closure_fixture(monkeypatch, [])
    packages.protection.append(file_protection(deployed={named["deployed"].digest}))
    ambiguous = version(9, 21, image_digest=digest("q"), metadata_complete=False)
    delete_then(
        monkeypatch,
        packages,
        named["old_index"].id,
        lambda: packages.versions.append(ambiguous),
    )

    run(retention_one_args())

    assert packages.deleted == [named["old_index"].id]
    assert "ambiguous" in capsys.readouterr().out


@pytest.mark.parametrize("tag", ["nightly", "latest"])
def test_member_gaining_a_channel_tag_between_deletions_is_kept(
    monkeypatch: pytest.MonkeyPatch, tag: str
) -> None:
    packages, named = historical_closure_fixture(monkeypatch, [])
    packages.protection.append(file_protection(deployed={named["deployed"].digest}))
    delete_then(
        monkeypatch,
        packages,
        named["old_index"].id,
        lambda: packages.registry.tags.__setitem__(tag, named["child"].digest),
    )

    run(retention_one_args())

    assert packages.deleted == [named["old_index"].id]


def test_unscanned_protected_digest_between_deletions_stops_group(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    packages, named = historical_closure_fixture(monkeypatch, [])
    deployed = named["deployed"].digest
    packages.protection.append(file_protection(deployed={deployed}))
    delete_then(
        monkeypatch,
        packages,
        named["old_index"].id,
        lambda: packages.protection.__setitem__(
            0, file_protection(deployed={deployed}, protected={digest("z")})
        ),
    )

    run(retention_one_args())

    assert packages.deleted == [named["old_index"].id]
    assert "not scanned" in capsys.readouterr().out


def test_member_guard_failure_continues_with_next_group(monkeypatch: pytest.MonkeyPatch) -> None:
    packages, named = historical_closure_fixture(monkeypatch, [], second_old_root=True)
    deployed = named["deployed"].digest
    packages.protection.append(file_protection(deployed={deployed}))
    delete_then(
        monkeypatch,
        packages,
        named["old_index"].id,
        lambda: packages.protection.__setitem__(
            0, file_protection(deployed={deployed}, protected={named["child"].digest})
        ),
    )

    result = run(retention_one_args())

    assert result == 0
    assert packages.deleted == [named["old_index"].id, named["old_root"].id]
    assert named["child"].id in {item.id for item in packages.versions}


def retention_race_fixture(
    monkeypatch: pytest.MonkeyPatch,
) -> tuple[MutablePackages, dict[str, PackageVersion]]:
    """N=1: root A retained, unrelated roots B then C deletable, deployed digest kept."""
    retained = version(1, 20, image_digest=digest("r"))
    newer_candidate = version(2, 8, image_digest=digest("b"))
    older_candidate = version(3, 3, image_digest=digest("o"))
    deployed = version(4, 1, image_digest=digest("d"))
    named = {
        "retained": retained,
        "newer_candidate": newer_candidate,
        "older_candidate": older_candidate,
        "deployed": deployed,
    }
    registry = MutableRegistry(
        manifests={item.digest: artifact_manifest() for item in named.values()},
        referrers={},
    )
    packages = MutablePackages(
        list(named.values()), registry, [file_protection(deployed={deployed.digest})]
    )
    monkeypatch.setattr("scripts.ghcr_cleanup.GitHubPackagesClient", lambda *_, **__: packages)
    monkeypatch.setattr("scripts.ghcr_cleanup.GHCRRegistryClient", lambda *_, **__: registry)
    scheduled_environment(monkeypatch, enabled="true")
    return packages, named


def mutate_before_call(
    monkeypatch: pytest.MonkeyPatch,
    packages: MutablePackages,
    method: str,
    call: int,
    action: Callable[[], None],
) -> None:
    """Run ``action`` just before the ``call``-th call of ``packages.<method>``.

    Calls are the initial scan (1), the first group's preflight (2), then its member
    guard (3), so ``call=3`` changes state after preflight but before the first delete.
    """
    original = getattr(packages, method)
    calls = 0

    def mutate_then_call() -> object:
        nonlocal calls
        calls += 1
        if calls == call:
            action()
        return original()

    monkeypatch.setattr(packages, method, mutate_then_call)


def test_expired_cleanup_budget_stops_before_delete_and_reports_failure(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    packages, _ = retention_race_fixture(monkeypatch)
    clock = [0]
    monkeypatch.setattr("scripts.ghcr_cleanup.monotonic", lambda: clock[-1], raising=False)
    # Simulate a slow final metadata refresh, with less than an hour left on the runner.
    mutate_before_call(monkeypatch, packages, "list_versions", 3, lambda: clock.append(5 * 3600 + 1))

    assert run(retention_one_args()) == 1
    assert packages.deleted == []
    assert "cleanup time budget" in capsys.readouterr().out


def test_failed_oci_recheck_stops_before_deleting_any_group(monkeypatch: pytest.MonkeyPatch) -> None:
    packages, _ = retention_race_fixture(monkeypatch)

    def fail_recheck(_: str) -> None:
        raise CleanupError("OCI referrers unavailable")

    mutate_before_call(
        monkeypatch, packages, "list_versions", 2,
        lambda: monkeypatch.setattr(packages.registry, "get_referrers", fail_recheck),
    )
    assert run(retention_one_args()) == 1
    assert packages.deleted == []


def test_revalidation_does_not_rescan_unrelated_history_for_each_group(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    packages, named = retention_race_fixture(monkeypatch)
    history = [version(i, 4, image_digest=digest(str(i))) for i in range(5, 25)]
    packages.versions.extend(history)
    packages.registry.manifests.update({v.digest: artifact_manifest() for v in history})
    reads: list[str] = []
    get_referrers = packages.registry.get_referrers

    def track_reads(image_digest: str) -> list[dict[str, str]]:
        reads.append(image_digest)
        return get_referrers(image_digest)

    monkeypatch.setattr(packages.registry, "get_referrers", track_reads)
    assert run(retention_one_args()) == 0
    assert len(packages.deleted) == len(history) + 2
    assert all(reads.count(v.digest) <= 2 for v in history)
    assert reads.count(named["deployed"].digest) > 1


def test_new_protected_referrer_between_groups_is_kept(monkeypatch: pytest.MonkeyPatch) -> None:
    packages, named = retention_race_fixture(monkeypatch)
    deployed = named["deployed"].digest
    older = named["older_candidate"].digest
    delete_then(
        monkeypatch,
        packages,
        named["newer_candidate"].id,
        lambda: packages.registry.referrers.update({deployed: [older]}),
    )

    assert run(retention_one_args()) == 0
    assert packages.deleted == [named["newer_candidate"].id]


def test_retained_root_tagged_after_preflight_keeps_next_candidate(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    packages, named = retention_race_fixture(monkeypatch)
    tagged = version(1, 20, tags=("v1.2.3",), image_digest=named["retained"].digest)
    mutate_before_call(
        monkeypatch, packages, "list_versions", 3, lambda: replace_version(packages, tagged)
    )

    result = run(retention_one_args())

    # B is now the newest eligible root, so only C (outside N=1) is deleted.
    assert result == 0
    assert packages.deleted == [named["older_candidate"].id]
    assert "package state changed after group revalidation" in capsys.readouterr().out


def test_retained_root_protected_after_preflight_keeps_next_candidate(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    packages, named = retention_race_fixture(monkeypatch)
    protection = file_protection(
        deployed={named["deployed"].digest}, protected={named["retained"].digest}
    )
    mutate_before_call(
        monkeypatch,
        packages,
        "get_protection_config",
        3,
        lambda: packages.protection.__setitem__(0, protection),
    )

    result = run(retention_one_args())

    assert result == 0
    assert packages.deleted == [named["older_candidate"].id]


def test_retained_root_removed_after_preflight_keeps_next_candidate(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    packages, named = retention_race_fixture(monkeypatch)
    retained = named["retained"]

    def remove_retained() -> None:
        packages.versions.remove(retained)
        packages.registry.manifests.pop(retained.digest)

    mutate_before_call(monkeypatch, packages, "list_versions", 3, remove_retained)

    result = run(retention_one_args())

    assert result == 0
    assert packages.deleted == [named["older_candidate"].id]
