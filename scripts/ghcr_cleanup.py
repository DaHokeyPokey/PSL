from __future__ import annotations

import argparse
import base64
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from collections import deque
from dataclasses import dataclass, field
from datetime import datetime, timezone
from enum import Enum
from time import monotonic, sleep, time
from typing import Any, Callable, Iterable, Mapping, Sequence, TypeVar

DEFAULT_RETENTION_COUNT = 0
_MAX_EXTRA_MANIFESTS = 1000
_RUN_BUDGET_SECONDS = 5 * 60 * 60  # Leave time to report before the hosted runner's six-hour cutoff.
_DEPLOYED_TAGS = ("beta", "latest")
_CHANNEL_TAGS = ("nightly", *_DEPLOYED_TAGS)
PACKAGE_OWNER = "dahokeypokey"
PACKAGE_NAME = "psl"
REGISTRY_REPOSITORY = "dahokeypokey/psl"
REGISTRY_HOST = "ghcr.io"
DELETE_CONFIRMATION = "DELETE_GHCR_HISTORY"
SCHEDULED_DELETION_ENABLED_ENV = "GHCR_SCHEDULED_DELETION_ENABLED"
REPOSITORY = "DaHokeyPokey/PSL"
PROTECTION_FILE_PATH = ".github/ghcr-protection.json"
PROTECTION_FILE_REF = "main"
_PROTECTION_KEYS = frozenset({"deployed_digests", "protected_digests"})
_DIGEST_RE = re.compile(r"^sha256:[0-9a-f]{64}$")
_INDEX_MEDIA_TYPES = frozenset(
    {
        "application/vnd.oci.image.index.v1+json",
        "application/vnd.docker.distribution.manifest.list.v2+json",
    }
)
_IMAGE_MEDIA_TYPES = frozenset(
    {
        "application/vnd.oci.image.manifest.v1+json",
        "application/vnd.docker.distribution.manifest.v2+json",
    }
)
_ARTIFACT_MEDIA_TYPES = frozenset({"application/vnd.oci.artifact.manifest.v1+json"})


class CleanupError(RuntimeError):
    """Safe-to-report cleanup failure without response bodies or credentials."""


class _GroupChanged(CleanupError):
    """A successful safety check found that this group is no longer eligible."""


class DecisionAction(Enum):
    KEEP = "KEEP"
    DELETE = "DELETE"
    SKIP = "SKIP"


@dataclass(frozen=True)
class PackageVersion:
    id: int
    digest: str
    tags: tuple[str, ...]
    created_at: str
    metadata_complete: bool = True


@dataclass(frozen=True)
class Decision:
    version: PackageVersion
    action: DecisionAction
    reason: str


@dataclass(frozen=True)
class RetentionPlan:
    decisions: tuple[Decision, ...]
    eligible_history: tuple[PackageVersion, ...]
    historical_retained: tuple[PackageVersion, ...]
    deletion_candidates: tuple[PackageVersion, ...]

    def decision_for(self, version_id: int) -> Decision:
        for decision in self.decisions:
            if decision.version.id == version_id:
                return decision
        raise KeyError(version_id)


@dataclass(frozen=True)
class TagResolution:
    digests: frozenset[str]
    complete: bool
    reason: str = ""


@dataclass(frozen=True)
class Snapshot:
    versions: tuple[PackageVersion, ...]
    plan: RetentionPlan
    current_tag_digests: frozenset[str]
    protected_digests: frozenset[str]
    deployed_digests: frozenset[str]
    related_digests: frozenset[str]
    relationships_complete: bool
    safety_complete: bool
    safety_reason: str
    oci_report: OCIReport = field(default_factory=lambda: OCIReport({}, {}, frozenset()))


@dataclass(frozen=True)
class HttpJsonResponse:
    body: Any
    headers: Mapping[str, str]
    status: int = 200


class HttpRequestError(CleanupError):
    def __init__(self, message: str, status: int | None = None) -> None:
        super().__init__(message)
        self.status = status


def normalize_digest(value: object) -> str | None:
    if not isinstance(value, str):
        return None
    candidate = value.strip()
    if "@" in candidate:
        candidate = candidate.rsplit("@", 1)[-1]
    candidate = candidate.lower()
    return candidate if _DIGEST_RE.fullmatch(candidate) else None


def parse_digest_values(value: str) -> frozenset[str]:
    digests: set[str] = set()
    for item in re.split(r"[\s,]+", value.strip()):
        if not item:
            continue
        digest = normalize_digest(item)
        if digest is None:
            raise CleanupError("protected digest metadata is invalid")
        digests.add(digest)
    return frozenset(digests)


@dataclass(frozen=True)
class ProtectionConfig:
    deployed_digests: frozenset[str]
    protected_digests: frozenset[str]


def parse_protection_config(text: str) -> ProtectionConfig:
    try:
        payload = json.loads(text)
    except json.JSONDecodeError as error:
        raise CleanupError("protection file is not valid JSON") from error
    if not isinstance(payload, Mapping) or set(payload) != _PROTECTION_KEYS:
        raise CleanupError("protection file must contain exactly deployed_digests and protected_digests")
    parsed: dict[str, frozenset[str]] = {}
    for key in _PROTECTION_KEYS:
        values = payload[key]
        if not isinstance(values, list):
            raise CleanupError(f"protection file {key} must be a list")
        digests: set[str] = set()
        for value in values:
            normalized = normalize_digest(value)
            if normalized is None:
                raise CleanupError(f"protection file {key} contains an invalid digest")
            digests.add(normalized)
        parsed[key] = frozenset(digests)
    return ProtectionConfig(
        deployed_digests=parsed["deployed_digests"],
        protected_digests=parsed["protected_digests"],
    )


def _created_key(version: PackageVersion) -> datetime | None:
    try:
        parsed = datetime.fromisoformat(version.created_at.replace("Z", "+00:00"))
    except (TypeError, ValueError):
        return None
    if parsed.tzinfo is None:
        return None
    return parsed.astimezone(timezone.utc)


def _version_usable(version: PackageVersion) -> bool:
    return (
        version.metadata_complete
        and bool(version.digest)
        and _created_key(version) is not None
    )


def _join_safety_reasons(reasons: Iterable[str]) -> str:
    return "; ".join(dict.fromkeys(reason for reason in reasons if reason))


def resolve_current_tag_digests(
    versions: Iterable[PackageVersion],
    required_tags: Sequence[str] = _CHANNEL_TAGS,
) -> TagResolution:
    matches: dict[str, list[PackageVersion]] = {tag: [] for tag in required_tags}
    for version in versions:
        for tag in required_tags:
            if tag in version.tags:
                matches[tag].append(version)

    digests: set[str] = set()
    reasons: list[str] = []
    complete = True
    for tag, tagged_versions in matches.items():
        if len(tagged_versions) > 1:
            complete = False
            reasons.append(f"current {tag} tag resolves to multiple versions")
        for version in tagged_versions:
            if not version.digest:
                complete = False
                reasons.append(f"current {tag} tag has no digest")
            else:
                digests.add(version.digest)
    return TagResolution(frozenset(digests), complete, _join_safety_reasons(reasons))


def classify_versions(
    versions: Iterable[PackageVersion],
    retention_count: int = DEFAULT_RETENTION_COUNT,
    *,
    current_tag_digests: Iterable[str] = (),
    protected_digests: Iterable[str] = (),
    deployed_digests: Iterable[str] = (),
    related_digests: Iterable[str] = (),
    safety_complete: bool = True,
    safety_reason: str = "",
    historical_root_digests: Iterable[str] | None = None,
    historical_retained_root_digests: Iterable[str] = (),
    historical_retained_related_digests: Iterable[str] = (),
) -> RetentionPlan:
    if not isinstance(retention_count, int) or retention_count < 0:
        raise ValueError("retention count must be a non-negative integer")

    versions = tuple(versions)
    current = set(current_tag_digests)
    protected = set(protected_digests)
    deployed = set(deployed_digests)
    related = set(related_digests)
    root_mode = historical_root_digests is not None
    historical_roots = set(historical_root_digests or ())
    retained_roots = set(historical_retained_root_digests)
    retained_related = set(historical_retained_related_digests)
    decisions: list[Decision] = []
    eligible_roots: list[PackageVersion] = []
    eligible_records: list[PackageVersion] = []

    for version in versions:
        if version.digest in current:
            decisions.append(Decision(version, DecisionAction.KEEP, "current channel digest"))
        elif version.tags and version.metadata_complete:
            tags = ", ".join(version.tags)
            decisions.append(Decision(version, DecisionAction.KEEP, f"tagged: {tags}"))
        elif version.digest in deployed:
            decisions.append(Decision(version, DecisionAction.KEEP, "currently deployed digest"))
        elif version.digest in protected:
            decisions.append(Decision(version, DecisionAction.KEEP, "explicitly protected digest"))
        elif version.digest in related:
            decisions.append(Decision(version, DecisionAction.KEEP, "required by protected OCI object"))
        elif not _version_usable(version):
            decisions.append(Decision(version, DecisionAction.SKIP, "ambiguous package metadata"))
        elif root_mode and version.digest in retained_related:
            if version.digest in retained_roots:
                eligible_roots.append(version)
            else:
                decisions.append(
                    Decision(version, DecisionAction.KEEP, "required by retained historical root")
                )
        elif root_mode and version.digest in historical_roots:
            eligible_roots.append(version)
        elif root_mode:
            eligible_records.append(version)
        else:
            eligible_roots.append(version)

    eligible_roots.sort(
        key=lambda version: (_created_key(version), version.id, version.digest),
        reverse=True,
    )
    historical_retained = tuple(eligible_roots[:retention_count])
    retained_ids = {version.id for version in historical_retained}
    historical_index = {version.id: index + 1 for index, version in enumerate(historical_retained)}
    deletion_candidates: list[PackageVersion] = []

    for version in eligible_roots:
        if version.id in retained_ids:
            decisions.append(
                Decision(
                    version,
                    DecisionAction.KEEP,
                    f"historical rollback {historical_index[version.id]}/{retention_count}",
                )
            )
        elif safety_complete:
            deletion_candidates.append(version)
            decisions.append(
                Decision(version, DecisionAction.DELETE, "historical version beyond retention limit")
            )
        else:
            decisions.append(
                Decision(
                    version,
                    DecisionAction.SKIP,
                    safety_reason or "cleanup safety checks incomplete",
                )
            )

    for version in eligible_records:
        if safety_complete:
            deletion_candidates.append(version)
            decisions.append(
                Decision(
                    version,
                    DecisionAction.DELETE,
                    "OCI object outside retained historical root closure",
                )
            )
        else:
            decisions.append(
                Decision(
                    version,
                    DecisionAction.SKIP,
                    safety_reason or "cleanup safety checks incomplete",
                )
            )

    eligible_history = tuple(
        sorted(
            (*eligible_roots, *eligible_records),
            key=lambda version: (_created_key(version), version.id, version.digest),
            reverse=True,
        )
    )
    deletion_candidates.sort(
        key=lambda version: (_created_key(version), version.id, version.digest),
        reverse=True,
    )
    order = {version.id: index for index, version in enumerate(versions)}
    decisions.sort(key=lambda decision: order.get(decision.version.id, decision.version.id))
    return RetentionPlan(
        decisions=tuple(decisions),
        eligible_history=eligible_history,
        historical_retained=historical_retained,
        deletion_candidates=tuple(deletion_candidates),
    )


def revalidate_candidate(
    original: PackageVersion,
    refreshed: PackageVersion | None,
    *,
    deletion_digests: Iterable[str],
    current_tag_digests: Iterable[str],
    protected_digests: Iterable[str],
    related_digests: Iterable[str],
    relationships_complete: bool,
    relationship_reason: str = "",
) -> Decision:
    if refreshed is None:
        return Decision(original, DecisionAction.SKIP, "metadata refresh failed")
    if refreshed.id != original.id or refreshed.digest != original.digest:
        return Decision(original, DecisionAction.SKIP, "metadata changed during revalidation")
    if not _version_usable(refreshed):
        return Decision(original, DecisionAction.SKIP, "ambiguous metadata during revalidation")
    if frozenset(refreshed.tags) != frozenset(original.tags):
        reason = (
            "candidate became tagged"
            if refreshed.tags and not original.tags
            else "candidate tag metadata changed"
        )
        return Decision(original, DecisionAction.SKIP, reason)
    if refreshed.digest in set(current_tag_digests):
        return Decision(original, DecisionAction.SKIP, "candidate is current channel digest")
    if refreshed.digest in set(protected_digests):
        return Decision(original, DecisionAction.SKIP, "candidate became explicitly protected")
    if refreshed.digest in set(related_digests):
        return Decision(original, DecisionAction.SKIP, "candidate became required by protected OCI object")
    if not relationships_complete:
        return Decision(
            original,
            DecisionAction.SKIP,
            relationship_reason or "OCI relationship scan incomplete",
        )
    if refreshed.digest not in set(deletion_digests):
        return Decision(original, DecisionAction.SKIP, "retention window changed")
    return Decision(original, DecisionAction.DELETE, "revalidated outside retention window")


def paginate_versions(
    fetch_page: Callable[[int, int], Sequence[Mapping[str, object]]],
    *,
    per_page: int = 100,
    max_pages: int = 1000,
) -> Iterable[Mapping[str, object]]:
    if per_page <= 0 or max_pages <= 0:
        raise ValueError("pagination limits must be positive")
    for page in range(1, max_pages + 1):
        items = fetch_page(page, per_page)
        if not isinstance(items, Sequence) or isinstance(items, (str, bytes)):
            raise CleanupError("GitHub Packages pagination returned invalid data")
        for item in items:
            if not isinstance(item, Mapping):
                raise CleanupError("GitHub Packages pagination returned invalid metadata")
            yield item
        if len(items) < per_page:
            return
    raise CleanupError("GitHub Packages pagination limit reached before completion")


def _container_tags(payload: Mapping[str, object]) -> tuple[str, ...] | None:
    metadata = payload.get("metadata")
    if not isinstance(metadata, Mapping):
        return None
    container = metadata.get("container")
    if not isinstance(container, Mapping):
        container = metadata.get("container_metadata")
    if not isinstance(container, Mapping) or "tags" not in container:
        return None
    tags = container.get("tags")
    if not isinstance(tags, list) or not all(isinstance(tag, str) for tag in tags):
        return None
    return tuple(sorted(set(tag.strip() for tag in tags if tag.strip())))


def parse_package_version(payload: Mapping[str, object]) -> PackageVersion:
    version_id = payload.get("id")
    if not isinstance(version_id, (int, str)):
        raise CleanupError("GitHub Packages version metadata has no valid id")
    try:
        parsed_id = int(version_id)
    except ValueError as error:
        raise CleanupError("GitHub Packages version metadata has no valid id") from error

    metadata = payload.get("metadata")
    metadata_digest: object = None
    if isinstance(metadata, Mapping):
        container = metadata.get("container")
        if not isinstance(container, Mapping):
            container = metadata.get("container_metadata")
        if isinstance(container, Mapping):
            metadata_digest = container.get("digest")
    digest = normalize_digest(payload.get("name")) or normalize_digest(metadata_digest) or ""
    tags = _container_tags(payload)
    created_at = payload.get("created_at")
    metadata_complete = (
        bool(digest)
        and tags is not None
        and isinstance(created_at, str)
        and _created_key(
            PackageVersion(parsed_id, digest, tags or (), created_at or "", True)
        )
        is not None
    )
    return PackageVersion(
        id=parsed_id,
        digest=digest,
        tags=tags or (),
        created_at=created_at if isinstance(created_at, str) else "",
        metadata_complete=metadata_complete,
    )


def _descriptor_digest(descriptor: object) -> str:
    if not isinstance(descriptor, Mapping):
        raise CleanupError("OCI descriptor metadata is ambiguous")
    digest = normalize_digest(descriptor.get("digest"))
    if digest is None:
        raise CleanupError("OCI descriptor has no valid digest")
    return digest


def _manifest_descriptors(manifest: Mapping[str, object], key: str) -> list[Mapping[str, object]]:
    descriptors = manifest.get(key, [])
    if not isinstance(descriptors, list):
        raise CleanupError(f"OCI {key} metadata is ambiguous")
    result: list[Mapping[str, object]] = []
    for descriptor in descriptors:
        if not isinstance(descriptor, Mapping):
            raise CleanupError(f"OCI {key} descriptor metadata is ambiguous")
        result.append(descriptor)
    return result


@dataclass(frozen=True)
class OCIReport:
    dependencies: Mapping[str, frozenset[str]]
    parent_edges: Mapping[str, frozenset[str]]
    scanned_manifests: frozenset[str]
    missing_manifests: frozenset[str] = frozenset()


def _check_deadline(deadline: float | None) -> None:
    if deadline is not None and monotonic() >= deadline:
        raise CleanupError("cleanup time budget exhausted; remaining versions left untouched")


def _scan_oci_graph(
    registry: Any,
    roots: Iterable[str],
    *,
    max_objects: int = 1000,
    deadline: float | None = None,
) -> OCIReport:
    dependencies: dict[str, set[str]] = {}
    parent_edges: dict[str, set[str]] = {}
    missing_manifests: set[str] = set()
    queue: deque[str] = deque()
    for root in roots:
        normalized = normalize_digest(root)
        if normalized is None:
            raise CleanupError("protected OCI root has no valid digest")
        queue.append(normalized)

    visited: set[str] = set()
    while queue:
        image_digest = queue.popleft()
        if image_digest in visited:
            continue
        if len(visited) >= max_objects:
            raise CleanupError("OCI relationship scan exceeded safety limit")
        _check_deadline(deadline)
        visited.add(image_digest)
        try:
            manifest = registry.get_manifest(image_digest)
            referrers = registry.get_referrers(image_digest)
        except HttpRequestError as error:
            if error.status == 404:
                missing_manifests.add(image_digest)
                continue
            raise
        except CleanupError:
            raise
        except Exception as error:
            raise CleanupError("OCI relationship scan failed") from error
        if not isinstance(manifest, Mapping) or not isinstance(referrers, Sequence):
            raise CleanupError("OCI relationship response is ambiguous")
        if isinstance(referrers, (str, bytes)):
            raise CleanupError("OCI referrer response is ambiguous")
        media_type = manifest.get("mediaType")
        if not isinstance(media_type, str):
            raise CleanupError("OCI manifest media type is missing")
        media_type = media_type.lower()
        if media_type not in _INDEX_MEDIA_TYPES | _IMAGE_MEDIA_TYPES | _ARTIFACT_MEDIA_TYPES:
            raise CleanupError("OCI manifest media type is unsupported")

        direct: set[str] = set()
        child_edges = parent_edges.setdefault(image_digest, set())
        child_descriptors = _manifest_descriptors(manifest, "manifests")
        if media_type in _INDEX_MEDIA_TYPES:
            if not child_descriptors:
                raise CleanupError("OCI index has no readable child metadata")
            for descriptor in child_descriptors:
                child_digest = _descriptor_digest(descriptor)
                direct.add(child_digest)
                child_edges.add(child_digest)
                queue.append(child_digest)

        if media_type in _IMAGE_MEDIA_TYPES:
            if "config" not in manifest or not isinstance(manifest["config"], Mapping):
                raise CleanupError("OCI image manifest config is missing")
            if "layers" not in manifest or not isinstance(manifest["layers"], list):
                raise CleanupError("OCI image manifest layers are missing")
            config_digest = _descriptor_digest(manifest["config"])
            direct.add(config_digest)
            child_edges.add(config_digest)
            for descriptor in _manifest_descriptors(manifest, "layers"):
                layer_digest = _descriptor_digest(descriptor)
                direct.add(layer_digest)
                child_edges.add(layer_digest)

        if media_type in _ARTIFACT_MEDIA_TYPES:
            if "blobs" not in manifest or not isinstance(manifest["blobs"], list):
                raise CleanupError("OCI artifact manifest blobs are missing")
            for descriptor in _manifest_descriptors(manifest, "blobs"):
                blob_digest = _descriptor_digest(descriptor)
                direct.add(blob_digest)
                child_edges.add(blob_digest)
            if "config" in manifest:
                config_digest = _descriptor_digest(manifest["config"])
                direct.add(config_digest)
                child_edges.add(config_digest)

        subject = manifest.get("subject")
        if subject is not None:
            subject_digest = _descriptor_digest(subject)
            direct.add(subject_digest)
            parent_edges.setdefault(subject_digest, set()).add(image_digest)
            queue.append(subject_digest)

        annotations = manifest.get("annotations", {})
        if annotations is not None and not isinstance(annotations, Mapping):
            raise CleanupError("OCI annotations are ambiguous")
        if isinstance(annotations, Mapping):
            for key, value in annotations.items():
                annotation_digest = normalize_digest(value)
                if annotation_digest is not None:
                    direct.add(annotation_digest)
                    if isinstance(key, str) and key.endswith("reference.digest"):
                        parent_edges.setdefault(annotation_digest, set()).add(image_digest)
                    else:
                        child_edges.add(annotation_digest)
                elif isinstance(key, str) and key.endswith("reference.digest"):
                    raise CleanupError("OCI reference annotation is ambiguous")

        for descriptor in referrers:
            referrer_digest = _descriptor_digest(descriptor)
            direct.add(referrer_digest)
            child_edges.add(referrer_digest)
            queue.append(referrer_digest)
        dependencies[image_digest] = direct

    return OCIReport(
        dependencies={digest: frozenset(items) for digest, items in dependencies.items()},
        parent_edges={digest: frozenset(items) for digest, items in parent_edges.items()},
        scanned_manifests=frozenset(visited),
        missing_manifests=frozenset(missing_manifests),
    )


def _oci_closure(report: OCIReport, roots: Iterable[str]) -> frozenset[str]:
    closure: set[str] = set()
    queue: list[str] = []
    for root in roots:
        normalized = normalize_digest(root)
        if normalized is None:
            raise CleanupError("protected OCI root has no valid digest")
        queue.append(normalized)
    while queue:
        image_digest = queue.pop(0)
        if image_digest in closure:
            continue
        closure.add(image_digest)
        queue.extend(report.dependencies.get(image_digest, ()))
    return frozenset(closure)


def _historical_root_digests(
    eligible_versions: Iterable[PackageVersion],
    report: OCIReport,
) -> frozenset[str]:
    incoming: set[str] = set()
    for parent, children in report.parent_edges.items():
        incoming.update(child for child in children if child != parent)
    return frozenset(
        version.digest
        for version in eligible_versions
        if version.digest not in incoming
    )


def collect_protected_oci_digests(
    registry: Any,
    roots: Iterable[str],
    *,
    max_objects: int = 1000,
) -> frozenset[str]:
    report = _scan_oci_graph(registry, roots, max_objects=max_objects)
    return _oci_closure(report, roots)


class _RateLimited(CleanupError):
    def __init__(self, delay: int) -> None:
        super().__init__("GitHub Packages read rate limit reached")
        self.delay = delay


def _quota_delay(headers: Mapping[str, str]) -> int:
    retry = headers.get("Retry-After", "")
    reset = headers.get("X-RateLimit-Reset", "")
    delay = int(retry) if re.fullmatch(r"[0-9]{1,10}", retry) else 0
    if headers.get("X-RateLimit-Remaining") == "0" and re.fullmatch(r"[0-9]{1,10}", reset):
        delay = max(delay, int(reset) - int(time()) + 1)
    return delay


_T = TypeVar("_T")


def _quota_read(deadline: float, check: Callable[..., _T], *args: object) -> _T:
    # Restart the entire safety check, not just the page that hit the limit.
    try:
        return check(*args)
    except _RateLimited as error:
        if monotonic() + error.delay >= deadline:
            raise CleanupError("rate limit reset exceeds cleanup time budget") from None
        print(f"GitHub read quota exhausted; rechecking in {error.delay}s", flush=True)
        sleep(error.delay)
    _check_deadline(deadline)
    return check(*args)


class GitHubPackagesClient:
    def __init__(
        self,
        token: str,
        *,
        owner: str = PACKAGE_OWNER,
        package_name: str = PACKAGE_NAME,
        repository: str = REPOSITORY,
        api_base: str = "https://api.github.com",
        opener: Callable[..., Any] = urllib.request.urlopen,
        timeout: float = 30.0,
    ) -> None:
        if not token:
            raise CleanupError("GITHUB_TOKEN is unavailable")
        self.token = token
        self.owner = owner
        self.package_name = package_name
        self.repository = repository
        self.api_base = api_base.rstrip("/")
        self._cache: dict[str, HttpJsonResponse] = {}
        self.opener = opener
        self.timeout = timeout
        encoded_name = urllib.parse.quote(package_name, safe="")
        self.versions_url = (
            f"{self.api_base}/users/{urllib.parse.quote(owner, safe='')}"
            f"/packages/container/{encoded_name}/versions"
        )

    def _request(self, url: str, method: str = "GET") -> HttpJsonResponse:
        request = urllib.request.Request(url, method=method)
        request.add_header("Accept", "application/vnd.github+json")
        request.add_header("Authorization", f"Bearer {self.token}")
        request.add_header("X-GitHub-Api-Version", "2022-11-28")
        cached = self._cache.get(url) if method == "GET" else None
        if cached is not None:
            request.add_header("If-None-Match", cached.headers["etag"])
        try:
            with self.opener(request, timeout=self.timeout) as response:
                body_bytes = response.read()
                body = json.loads(body_bytes.decode("utf-8")) if body_bytes else None
                headers = {key.lower(): value for key, value in response.headers.items()}
                result = HttpJsonResponse(body, headers, int(response.status))
                if method == "GET":
                    if result.status != 200:
                        raise CleanupError("unexpected GitHub Packages read status")
                    if re.fullmatch(r'(?:W/)?"[!#-~]*"', headers.get("etag", "")):
                        self._cache[url] = result
                    else:
                        self._cache.pop(url, None)
                return result
        except urllib.error.HTTPError as error:
            error.close()
            if error.code == 304 and cached is not None:
                # GitHub may omit the weak prefix on a matching 304 response.
                etag = error.headers.get("ETag", "")
                if etag.removeprefix("W/") == cached.headers["etag"].removeprefix("W/"):
                    return cached
            if method == "GET" and error.code in (403, 429):
                delay = _quota_delay(error.headers)
                if delay:
                    raise _RateLimited(delay) from None
            raise HttpRequestError(f"GitHub Packages API request failed ({error.code})", error.code) from None
        except (urllib.error.URLError, TimeoutError, OSError, json.JSONDecodeError) as error:
            raise CleanupError("GitHub Packages API request failed") from error

    def list_versions(self) -> tuple[PackageVersion, ...]:
        def fetch(page: int, per_page: int) -> Sequence[Mapping[str, object]]:
            query = urllib.parse.urlencode({"page": page, "per_page": per_page})
            response = self._request(f"{self.versions_url}?{query}")
            if not isinstance(response.body, list):
                raise CleanupError("GitHub Packages API returned invalid version list")
            return response.body

        raw_versions = paginate_versions(fetch)
        versions = tuple(parse_package_version(payload) for payload in raw_versions)
        ids = [version.id for version in versions]
        if len(ids) != len(set(ids)):
            raise CleanupError("GitHub Packages API returned duplicate version ids")
        digests = [version.digest for version in versions if version.digest]
        if len(digests) != len(set(digests)):
            raise CleanupError("GitHub Packages API returned duplicate version digests")
        return versions

    def get_version(self, version_id: int) -> PackageVersion:
        response = self._request(f"{self.versions_url}/{version_id}")
        if not isinstance(response.body, Mapping):
            raise CleanupError("GitHub Packages API returned invalid version metadata")
        return parse_package_version(response.body)

    def get_protection_config(self) -> ProtectionConfig:
        # Read from the default branch on every call so mid-run protection updates apply.
        path = urllib.parse.quote(PROTECTION_FILE_PATH, safe="/")
        query = urllib.parse.urlencode({"ref": PROTECTION_FILE_REF})
        response = self._request(
            f"{self.api_base}/repos/{self.repository}/contents/{path}?{query}"
        )
        body = response.body
        if (
            not isinstance(body, Mapping)
            or body.get("encoding") != "base64"
            or not isinstance(body.get("content"), str)
        ):
            raise CleanupError("protection file response is ambiguous")
        try:
            text = base64.b64decode(body["content"], validate=False).decode("utf-8")
        except (ValueError, UnicodeDecodeError) as error:
            raise CleanupError("protection file content is unreadable") from error
        return parse_protection_config(text)

    def delete_version(self, version_id: int) -> None:
        self._request(f"{self.versions_url}/{version_id}", method="DELETE")


class GHCRRegistryClient:
    def __init__(
        self,
        token: str,
        actor: str,
        *,
        repository: str = REGISTRY_REPOSITORY,
        registry_host: str = REGISTRY_HOST,
        opener: Callable[..., Any] = urllib.request.urlopen,
        timeout: float = 30.0,
    ) -> None:
        if not token:
            raise CleanupError("GITHUB_TOKEN is unavailable")
        if not actor:
            raise CleanupError("GITHUB_ACTOR is unavailable")
        self.token = token
        self.actor = actor
        self.repository = repository
        self.registry_host = registry_host
        self.opener = opener
        self.timeout = timeout
        self._bearer: str | None = None

    def _open(self, request: urllib.request.Request) -> Any:
        return self.opener(request, timeout=self.timeout)

    def _fetch_bearer(self) -> str:
        query = urllib.parse.urlencode(
            {"service": self.registry_host, "scope": f"repository:{self.repository}:pull"}
        )
        request = urllib.request.Request(f"https://{self.registry_host}/token?{query}")
        credentials = base64.b64encode(f"{self.actor}:{self.token}".encode()).decode()
        request.add_header("Authorization", f"Basic {credentials}")
        try:
            with self._open(request) as response:
                body = json.loads(response.read().decode("utf-8"))
        except (urllib.error.HTTPError, urllib.error.URLError, TimeoutError, OSError, json.JSONDecodeError) as error:
            raise CleanupError("GHCR authentication failed") from error
        bearer = body.get("token") or body.get("access_token") if isinstance(body, Mapping) else None
        if not isinstance(bearer, str) or not bearer:
            raise CleanupError("GHCR authentication response is ambiguous")
        return bearer

    def _request(self, path: str, accept: str) -> HttpJsonResponse:
        if self._bearer is None:
            self._bearer = self._fetch_bearer()
        request = urllib.request.Request(f"https://{self.registry_host}{path}")
        request.add_header("Accept", accept)
        request.add_header("Authorization", f"Bearer {self._bearer}")
        retries = 0
        while True:
            try:
                with self._open(request) as response:
                    body = json.loads(response.read().decode("utf-8"))
                    headers = {key.lower(): value for key, value in response.headers.items()}
                    return HttpJsonResponse(body, headers, int(response.status))
            except urllib.error.HTTPError as error:
                raise HttpRequestError(f"GHCR registry request failed ({error.code})", error.code) from None
            except (OSError, json.JSONDecodeError) as error:
                cause = error.reason if isinstance(error, urllib.error.URLError) else error
                if retries >= 2 or not isinstance(cause, (TimeoutError, ConnectionError)):
                    raise CleanupError("GHCR registry request failed") from error
                retries += 1
                sleep(retries)

    def resolve_tag(self, tag: str) -> str | None:
        if not tag or "/" in tag or "\n" in tag:
            raise CleanupError("GHCR tag metadata is invalid")
        path = f"/v2/{self.repository}/manifests/{urllib.parse.quote(tag, safe='')}"
        try:
            response = self._request(
                path,
                "application/vnd.oci.image.index.v1+json,"
                "application/vnd.docker.distribution.manifest.list.v2+json,"
                "application/vnd.oci.image.manifest.v1+json,"
                "application/vnd.docker.distribution.manifest.v2+json",
            )
        except HttpRequestError as error:
            if error.status == 404:
                return None
            raise
        digest = normalize_digest(response.headers.get("docker-content-digest"))
        if digest is None:
            raise CleanupError(f"GHCR tag {tag} has no readable digest")
        return digest

    def get_manifest(self, image_digest: str) -> Mapping[str, object]:
        digest = normalize_digest(image_digest)
        if digest is None:
            raise CleanupError("GHCR manifest digest is invalid")
        path = f"/v2/{self.repository}/manifests/{urllib.parse.quote(digest, safe=':')}"
        response = self._request(
            path,
            "application/vnd.oci.image.index.v1+json,"
            "application/vnd.docker.distribution.manifest.list.v2+json,"
            "application/vnd.oci.image.manifest.v1+json,"
            "application/vnd.docker.distribution.manifest.v2+json",
        )
        if not isinstance(response.body, Mapping):
            raise CleanupError("GHCR manifest response is ambiguous")
        return response.body

    def get_referrers(self, image_digest: str) -> list[Mapping[str, object]]:
        digest = normalize_digest(image_digest)
        if digest is None:
            raise CleanupError("GHCR referrer digest is invalid")
        accept = (
            "application/vnd.oci.image.index.v1+json,"
            "application/vnd.docker.distribution.manifest.list.v2+json"
        )
        path = f"/v2/{self.repository}/referrers/{urllib.parse.quote(digest, safe=':')}"
        try:
            response = self._request(path, accept)
        except HttpRequestError as error:
            if error.status != 404:
                raise
            referrers_tag = digest.replace(":", "-", 1)
            fallback_path = f"/v2/{self.repository}/manifests/{urllib.parse.quote(referrers_tag, safe='')}"
            try:
                response = self._request(fallback_path, accept)
            except HttpRequestError as fallback_error:
                if fallback_error.status == 404:
                    return []
                raise
        if not isinstance(response.body, Mapping):
            raise CleanupError("OCI referrer response is ambiguous")
        if response.headers.get("link"):
            raise CleanupError("OCI referrer pagination is incomplete")
        manifests = response.body.get("manifests")
        if not isinstance(manifests, list) or not all(isinstance(item, Mapping) for item in manifests):
            raise CleanupError("OCI referrer list is ambiguous")
        return manifests


@dataclass(frozen=True)
class _GroupCheck:
    previous: Snapshot
    expected_versions: frozenset[PackageVersion]
    group: tuple[PackageVersion, ...]
    deadline: float


def _snapshot(
    packages: GitHubPackagesClient,
    registry: GHCRRegistryClient,
    retention_count: int,
    protected_digests: frozenset[str],
    deployed_digests: frozenset[str],
    deadline: float | None = None,
    check: _GroupCheck | None = None,
) -> Snapshot:
    versions = packages.list_versions()
    metadata_reasons = [
        "package metadata incomplete"
        for version in versions
        if not _version_usable(version)
    ]
    resolution = resolve_current_tag_digests(versions)
    registry_tag_digests: set[str] = set()
    tag_reasons: list[str] = []
    for tag in _CHANNEL_TAGS:
        metadata_matches = [version for version in versions if tag in version.tags]
        try:
            registry_digest = registry.resolve_tag(tag)
        except CleanupError as error:
            registry_digest = None
            tag_reasons.append(str(error))
        if registry_digest is not None:
            registry_tag_digests.add(registry_digest)
            if len(metadata_matches) != 1 or metadata_matches[0].digest != registry_digest:
                tag_reasons.append(f"current {tag} tag metadata does not match registry digest")
        elif metadata_matches:
            tag_reasons.append(f"current {tag} tag metadata is not resolvable")
    current_tag_digests = frozenset(set(resolution.digests) | registry_tag_digests)
    protected_roots = {
        version.digest for version in versions if version.tags and version.digest
    }
    protected_roots.update(current_tag_digests)
    protected_roots.update(protected_digests)
    protected_roots.update(deployed_digests)
    scan_roots = {
        version.digest
        for version in versions
        if version.digest and _version_usable(version)
    }
    scan_roots.update(protected_roots)

    relationship_reasons: list[str] = []
    report = OCIReport({}, {}, frozenset())
    relationships_complete = True
    if scan_roots:
        try:
            # The paginated inventory is already bounded. Limit additional graph discovery.
            limit = len(scan_roots) + _MAX_EXTRA_MANIFESTS
            if (
                check is not None
                and not metadata_reasons
                and not tag_reasons
                and resolution.complete
                and frozenset(versions) == check.expected_versions
                and protected_digests == check.previous.protected_digests
                and deployed_digests == check.previous.deployed_digests
                and current_tag_digests == check.previous.current_tag_digests
                and not check.previous.oci_report.missing_manifests
            ):
                # Re-read mutable referrers for every kept root and the entire target group.
                # Only unrelated, unchanged history can reuse the prior complete scan.
                refresh = protected_roots | {item.digest for item in check.group}
                refresh.update(item.digest for item in check.previous.plan.historical_retained)
                live = _scan_oci_graph(registry, refresh, max_objects=limit, deadline=deadline)
                prior = check.previous.oci_report
                if (
                    not live.missing_manifests
                    and live.dependencies.items() <= prior.dependencies.items()
                    and all(
                        children <= prior.parent_edges.get(parent, frozenset())
                        for parent, children in live.parent_edges.items()
                    )
                ):
                    report = prior
            if not report.scanned_manifests:
                report = _scan_oci_graph(registry, scan_roots, max_objects=limit, deadline=deadline)
        except CleanupError as error:
            relationships_complete = False
            relationship_reasons.append(str(error))

    protected_related_digests = _oci_closure(report, protected_roots)
    incoming_digests = {
        child
        for children in report.parent_edges.values()
        for child in children
    }
    missing_protected_digests = report.missing_manifests & protected_roots
    missing_referenced_digests = report.missing_manifests & incoming_digests
    if missing_protected_digests:
        relationships_complete = False
        relationship_reasons.append("OCI relationship scan found missing protected manifest")
    if missing_referenced_digests:
        relationships_complete = False
        relationship_reasons.append("OCI relationship scan found missing referenced manifest")
    safety_reasons = metadata_reasons + [resolution.reason] + tag_reasons
    if not relationships_complete:
        safety_reasons.extend(relationship_reasons)
    safety_reason = _join_safety_reasons(safety_reasons)
    safety_complete = not safety_reason

    base_plan = classify_versions(
        versions,
        retention_count=0,
        current_tag_digests=current_tag_digests,
        protected_digests=protected_digests,
        deployed_digests=deployed_digests,
        related_digests=protected_related_digests,
        safety_complete=safety_complete,
        safety_reason=safety_reason,
    )
    historical_root_digests = _historical_root_digests(
        base_plan.eligible_history,
        report,
    )
    ordered_historical_roots = sorted(
        (
            version
            for version in base_plan.eligible_history
            if version.digest in historical_root_digests
        ),
        key=lambda version: (_created_key(version), version.id, version.digest),
        reverse=True,
    )
    retained_historical_roots = tuple(ordered_historical_roots[:retention_count])
    retained_root_digests = frozenset(
        version.digest for version in retained_historical_roots
    )
    retained_historical_related_digests = _oci_closure(
        report,
        retained_root_digests,
    )
    plan = classify_versions(
        versions,
        retention_count,
        current_tag_digests=current_tag_digests,
        protected_digests=protected_digests,
        deployed_digests=deployed_digests,
        related_digests=protected_related_digests,
        safety_complete=safety_complete,
        safety_reason=safety_reason,
        historical_root_digests=historical_root_digests,
        historical_retained_root_digests=retained_root_digests,
        historical_retained_related_digests=retained_historical_related_digests,
    )
    return Snapshot(
        versions=versions,
        plan=plan,
        current_tag_digests=current_tag_digests,
        protected_digests=protected_digests,
        deployed_digests=deployed_digests,
        related_digests=frozenset(
            set(protected_related_digests) | set(retained_historical_related_digests)
        ),
        relationships_complete=relationships_complete,
        safety_complete=safety_complete,
        safety_reason=safety_reason,
        oci_report=report,
    )


def deletion_groups(snapshot: Snapshot) -> tuple[tuple[PackageVersion, ...], ...]:
    """Group deletion candidates that share an OCI closure, each in parent-first order.

    Deleting a whole closure as one unit, parents first, keeps later scans from seeing a
    remaining parent with a missing child or reclassifying orphaned children as roots.
    """
    candidates = snapshot.plan.deletion_candidates
    by_digest = {version.digest: version for version in candidates}
    leader = {version.id: version.id for version in candidates}

    def find(version_id: int) -> int:
        while leader[version_id] != version_id:
            leader[version_id] = leader[leader[version_id]]
            version_id = leader[version_id]
        return version_id

    for version in candidates:
        for related_digest in _oci_closure(snapshot.oci_report, (version.digest,)):
            other = by_digest.get(related_digest)
            if other is not None:
                leader[find(other.id)] = find(version.id)

    members: dict[int, list[PackageVersion]] = {}
    for version in candidates:
        members.setdefault(find(version.id), []).append(version)
    return tuple(
        _deletion_order(group, snapshot.oci_report) for group in members.values()
    )


def _deletion_order(
    group: Sequence[PackageVersion],
    report: OCIReport,
) -> tuple[PackageVersion, ...]:
    by_digest = {version.digest: version for version in group}
    children: dict[str, set[str]] = {digest: set() for digest in by_digest}
    incoming = {digest: 0 for digest in by_digest}
    for parent_digest in by_digest:
        for child_digest in report.parent_edges.get(parent_digest, ()):
            if child_digest in by_digest and child_digest != parent_digest:
                if child_digest not in children[parent_digest]:
                    children[parent_digest].add(child_digest)
                    incoming[child_digest] += 1

    def newest_first(digest: str) -> tuple[Any, ...]:
        version = by_digest[digest]
        return (_created_key(version) is not None, _created_key(version), version.id)

    ordered: list[PackageVersion] = []
    ready = sorted((d for d, count in incoming.items() if count == 0), key=newest_first, reverse=True)
    while ready:
        current = ready.pop(0)
        ordered.append(by_digest[current])
        for child_digest in children[current]:
            incoming[child_digest] -= 1
            if incoming[child_digest] == 0:
                ready.append(child_digest)
        ready.sort(key=newest_first, reverse=True)
    if len(ordered) != len(group):
        raise CleanupError("OCI deletion group has a dependency cycle")
    return tuple(ordered)


def format_decision(decision: Decision, *, suffix: str = "") -> str:
    target = decision.version.digest or f"version-{decision.version.id}"
    tail = f"  {suffix}" if suffix else ""
    return f"{decision.action.value:<8} {target}  {decision.reason}{tail}"


def _print_summary(
    snapshot: Snapshot,
    retention_count: int,
    dry_run: bool,
    deleted_count: int,
    skipped_count: int,
) -> None:
    plan = snapshot.plan
    deployed_digests = snapshot.deployed_digests
    tagged_count = sum(bool(version.tags) for version in (decision.version for decision in plan.decisions))
    protected_count = sum(
        decision.action is DecisionAction.KEEP
        and "historical rollback" not in decision.reason
        for decision in plan.decisions
    )
    deployed_count = sum(
        decision.version.digest in deployed_digests for decision in plan.decisions
    )
    print("\nCleanup summary")
    print(f"execution mode: {'dry-run' if dry_run else 'destructive'}")
    print(f"scheduled deletion enabled: {str(_scheduled_deletion_enabled()).lower()}")
    print(f"configured retention count: {retention_count}")
    print(f"resolved moving-tag roots: {' '.join(sorted(snapshot.current_tag_digests)) or 'none'}")
    print(
        "operationally protected roots: "
        f"{len(snapshot.protected_digests | snapshot.deployed_digests)}"
    )
    print(f"configured deployed digests: {' '.join(sorted(deployed_digests)) or 'none'}")
    print(
        f"configured protected digests: {' '.join(sorted(snapshot.protected_digests)) or 'none'}"
    )
    print(f"total versions discovered: {len(plan.decisions)}")
    print(f"tagged versions: {tagged_count}")
    print(f"protected versions: {protected_count}")
    print(f"deployed versions: {deployed_count}")
    print(f"eligible historical versions: {len(plan.eligible_history)}")
    print(f"retained historical versions: {len(plan.historical_retained)}")
    print(f"deletion candidates: {len(plan.deletion_candidates)}")
    print(f"deleted versions: {deleted_count}")
    print(f"skipped/ambiguous versions: {skipped_count}")


def _scheduled_deletion_enabled() -> bool:
    return os.environ.get(SCHEDULED_DELETION_ENABLED_ENV) == "true"


def _authorized_deletion(args: argparse.Namespace, deployed_digests: frozenset[str]) -> bool:
    if not args.allow_delete or os.environ.get("GITHUB_ACTIONS", "").lower() != "true":
        return False
    event_name = os.environ.get("GITHUB_EVENT_NAME")
    if event_name == "workflow_dispatch":
        return os.environ.get("GHCR_DELETE_CONFIRMATION") == DELETE_CONFIRMATION
    if event_name == "schedule":
        # Unattended deletion needs a deployed digest (current beta/latest or the protection
        # file); otherwise stay report-only.
        return _scheduled_deletion_enabled() and bool(deployed_digests)
    return False


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Safely retain and clean PSL GHCR history")
    parser.add_argument("--retention-count", type=int, default=DEFAULT_RETENTION_COUNT)
    parser.add_argument("--protected-digests", default="")
    parser.add_argument("--deployed-digest", default="")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--allow-delete", action="store_true")
    return parser


def _load_protection(
    packages: GitHubPackagesClient,
    manual_protected: frozenset[str],
    manual_deployed: frozenset[str],
) -> tuple[frozenset[str], frozenset[str]]:
    config = packages.get_protection_config()
    return (
        manual_protected | config.protected_digests,
        manual_deployed | config.deployed_digests,
    )


def run(args: argparse.Namespace) -> int:
    deadline = monotonic() + _RUN_BUDGET_SECONDS
    try:
        if args.retention_count < 0:
            raise CleanupError("retention count must be non-negative")
        manual_protected = parse_digest_values(args.protected_digests)
        manual_deployed = parse_digest_values(args.deployed_digest)
        token = os.environ.get("GITHUB_TOKEN", "")
        packages = GitHubPackagesClient(
            token, repository=os.environ.get("GITHUB_REPOSITORY", REPOSITORY)
        )
        registry = GHCRRegistryClient(token, os.environ.get("GITHUB_ACTOR", PACKAGE_OWNER))
        protected_digests, deployed_digests = _quota_read(
            deadline, _load_protection, packages, manual_protected, manual_deployed
        )
        if os.environ.get("GITHUB_EVENT_NAME") == "schedule":
            # Pin starting digests through every refresh. Nightly must not authorize deletion.
            for tag in _CHANNEL_TAGS:
                tag_digest = registry.resolve_tag(tag)
                if tag_digest is None:
                    continue
                if tag in _DEPLOYED_TAGS:
                    manual_deployed |= {tag_digest}
                else:
                    manual_protected |= {tag_digest}
            protected_digests |= manual_protected
            deployed_digests |= manual_deployed
        initial = _quota_read(
            deadline,
            _snapshot,
            packages,
            registry,
            args.retention_count,
            protected_digests,
            deployed_digests,
            deadline,
        )
    except (CleanupError, ValueError) as error:
        print(f"SKIP     all versions  {error}")
        print("\nCleanup summary")
        print("execution mode: dry-run")
        print(f"scheduled deletion enabled: {str(_scheduled_deletion_enabled()).lower()}")
        print(f"configured retention count: {getattr(args, 'retention_count', DEFAULT_RETENTION_COUNT)}")
        print("total versions discovered: unavailable")
        print("deletion candidates: 0")
        print("deleted versions: 0")
        print("skipped/ambiguous versions: unavailable")
        return 1

    authorized = _authorized_deletion(args, deployed_digests)
    dry_run = args.dry_run or not authorized
    if (
        os.environ.get("GITHUB_EVENT_NAME") == "schedule"
        and _scheduled_deletion_enabled()
        and not deployed_digests
    ):
        print(
            "SKIP     scheduled deletion  no beta or latest tag and no deployed digest configured;"
            " running report-only"
        )
    for decision in initial.plan.decisions:
        if decision.action is DecisionAction.DELETE:
            suffix = "dry-run" if dry_run else "pending revalidation"
            print(format_decision(decision, suffix=suffix))
        else:
            print(format_decision(decision))

    deleted_count = 0
    skipped_count = sum(
        decision.action is DecisionAction.SKIP for decision in initial.plan.decisions
    )
    interrupted = not initial.safety_complete
    if interrupted:
        print(f"SKIP     incomplete safety scan: {initial.safety_reason}")
    if not dry_run and not interrupted:
        previous = initial
        expected = frozenset(initial.versions)
        try:
            groups = deletion_groups(initial)
            if args.retention_count == 0:
                # Removing oldest groups first keeps newer inventory pages unchanged.
                groups = tuple(reversed(groups))
        except CleanupError as error:
            interrupted = True
            groups = ()
            for candidate in initial.plan.deletion_candidates:
                print(format_decision(Decision(candidate, DecisionAction.SKIP, str(error))))
                skipped_count += 1
        for group in groups:
            try:
                _check_deadline(deadline)
                ordered, preflight = _quota_read(
                    deadline,
                    _revalidate_group,
                    _GroupCheck(previous, expected, group, deadline),
                    args,
                    packages,
                    registry,
                    manual_protected,
                    manual_deployed,
                )
            except CleanupError as error:
                for member in group:
                    print(format_decision(Decision(member, DecisionAction.SKIP, str(error))))
                skipped_count += len(group)
                if not isinstance(error, _GroupChanged):
                    interrupted = True
                    break
                continue
            for position, member in enumerate(ordered):
                try:
                    _quota_read(
                        deadline,
                        _guard_member,
                        member,
                        args,
                        packages,
                        registry,
                        manual_protected,
                        manual_deployed,
                        preflight,
                        frozenset(deleted.id for deleted in ordered[:position]),
                    )
                    _check_deadline(deadline)
                except CleanupError as error:
                    # A known state change skips this group. A failed check stops the run.
                    interrupted = not isinstance(error, _GroupChanged)
                    for remaining in ordered[position:]:
                        reason = f"group stopped before deletion: {error}"
                        print(format_decision(Decision(remaining, DecisionAction.SKIP, reason)))
                    skipped_count += len(ordered) - position
                    break
                try:
                    packages.delete_version(member.id)
                except CleanupError as error:
                    # Stop the run: later scans must see this partial group, not more deletes.
                    for remaining in ordered[position:]:
                        reason = f"group deletion interrupted: {error}"
                        print(format_decision(Decision(remaining, DecisionAction.SKIP, reason)))
                    skipped_count += len(ordered) - position
                    interrupted = True
                    break
                deleted_count += 1
                print(
                    format_decision(
                        Decision(member, DecisionAction.DELETE, "revalidated deletion group"),
                        suffix="deleted",
                    )
                )
            else:
                # Only a fully deleted group can be subtracted from the verified inventory.
                previous = preflight
                expected = frozenset(preflight.versions).difference(ordered)
            if interrupted:
                break

    if interrupted:
        # Include later groups that we deliberately did not start.
        skipped_count = sum(
            decision.action is not DecisionAction.KEEP for decision in initial.plan.decisions
        ) - deleted_count
    _print_summary(
        initial,
        args.retention_count,
        dry_run,
        deleted_count,
        skipped_count,
    )
    return 1 if interrupted else 0


def _revalidate_group(
    check: _GroupCheck,
    args: argparse.Namespace,
    packages: GitHubPackagesClient,
    registry: GHCRRegistryClient,
    manual_protected: frozenset[str],
    manual_deployed: frozenset[str],
) -> tuple[tuple[PackageVersion, ...], Snapshot]:
    """Re-read protection and registry state, then return the group in deletion order.

    Also returns the fresh snapshot so each member's pre-delete guard can confirm state
    is unchanged and resolve protection closures without rescanning a partly deleted group.
    Raises CleanupError naming the first reason the group is no longer safe to delete.
    """
    fresh_protected, fresh_deployed = _load_protection(packages, manual_protected, manual_deployed)
    if not _authorized_deletion(args, fresh_deployed):
        raise CleanupError("deletion no longer authorized after protection refresh")
    group = check.group
    fresh = _snapshot(
        packages, registry, args.retention_count, fresh_protected, fresh_deployed, check.deadline, check
    )
    if not fresh.safety_complete:
        raise CleanupError(f"incomplete safety scan: {fresh.safety_reason}")
    refreshed_by_id = {version.id: version for version in fresh.versions}
    deletion_digests = frozenset(version.digest for version in fresh.plan.deletion_candidates)
    for member in group:
        decision = revalidate_candidate(
            member,
            refreshed_by_id.get(member.id),
            deletion_digests=deletion_digests,
            current_tag_digests=fresh.current_tag_digests,
            protected_digests=fresh.protected_digests,
            related_digests=fresh.related_digests,
            relationships_complete=fresh.safety_complete,
            relationship_reason=fresh.safety_reason,
        )
        if decision.action is not DecisionAction.DELETE:
            raise _GroupChanged(f"deletion group skipped: {decision.reason}")
    group_ids = frozenset(member.id for member in group)
    for fresh_group in deletion_groups(fresh):
        if frozenset(member.id for member in fresh_group) == group_ids:
            return fresh_group, fresh
    raise _GroupChanged("deletion group changed during revalidation")


def _guard_member(
    member: PackageVersion,
    args: argparse.Namespace,
    packages: GitHubPackagesClient,
    registry: GHCRRegistryClient,
    manual_protected: frozenset[str],
    manual_deployed: frozenset[str],
    preflight: Snapshot,
    deleted_ids: frozenset[int],
) -> None:
    """Check mutable safety state immediately before deleting one group member.

    Refreshes the protection file, the full paginated package-version list (all tags),
    and all moving channels. Reuses the preflight OCI report because manifests are immutable
    and a new scan would see the partly deleted group.
    Any digest the preflight did not scan stops the group, and so does
    any other change since preflight apart from this group's own deletions, because it could
    move the member back inside the retention window.
    Raises CleanupError naming why the member must not be deleted.
    """
    report = preflight.oci_report
    fresh_protected, fresh_deployed = _load_protection(packages, manual_protected, manual_deployed)
    if not _authorized_deletion(args, fresh_deployed):
        raise CleanupError("deletion no longer authorized after protection refresh")
    versions = packages.list_versions()
    if any(not _version_usable(version) for version in versions):
        raise CleanupError("package metadata became ambiguous before deletion")
    refreshed = next((version for version in versions if version.id == member.id), None)
    if refreshed is None or refreshed.digest != member.digest:
        raise _GroupChanged("metadata changed before deletion")
    if refreshed.tags:
        raise _GroupChanged("candidate became tagged before deletion")
    # Preflight scanned every listed version, and deleted members drop out of the list,
    # so an unscanned digest is new: its retention position and OCI references are unknown.
    if any(version.digest not in report.scanned_manifests for version in versions):
        raise _GroupChanged("package version appeared after group revalidation")
    # Every tagged version, not only the moving channels, protects its OCI closure.
    tag_digests: set[str] = {version.digest for version in versions if version.tags and version.digest}
    for tag in _CHANNEL_TAGS:
        tag_digest = registry.resolve_tag(tag)
        listed = [version.digest for version in versions if tag in version.tags]
        # Compare each channel on its own, as _snapshot does: a set comparison misses a dropped
        # or swapped tag. Absent on both sides is a channel that was never published. The list
        # itself must still equal preflight's (checked below), so each channel is unchanged too.
        if listed != ([] if tag_digest is None else [tag_digest]):
            raise CleanupError(f"current {tag} tag metadata does not match registry digest")
    if member.digest in tag_digests:
        raise _GroupChanged("candidate became current channel digest")
    operational = fresh_protected | fresh_deployed
    if member.digest in operational:
        raise _GroupChanged("candidate became explicitly protected")
    unscanned = (operational | tag_digests) - report.scanned_manifests
    if unscanned:
        raise _GroupChanged("protected or tagged digest was not scanned during group revalidation")
    if member.digest in _oci_closure(report, operational | tag_digests):
        raise _GroupChanged("candidate became required by protected OCI object")
    # A newer retained root gaining a tag or protection, or disappearing, shifts the
    # newest-N window without touching this member, so any other change stops the group.
    expected = {version for version in preflight.versions if version.id not in deleted_ids}
    if (
        set(versions) != expected
        or fresh_protected != preflight.protected_digests
        or fresh_deployed != preflight.deployed_digests
    ):
        raise _GroupChanged("package state changed after group revalidation")


def main(argv: Sequence[str] | None = None) -> int:
    return run(_parser().parse_args(argv))


if __name__ == "__main__":
    sys.exit(main())
