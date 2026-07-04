# LazyTrails

LazyTrails is a local-only workflow package for Codex-driven software work. It adds prompt starters, planning workflows, context handoff files, validation helpers, and AGENTS.md generation guidance so long-running work can stay scoped, resumable, and reviewable.

Current package version: `1.0.0`

See [CHANGELOG.md](CHANGELOG.md) for release history.


## Quickstart

Start with the five-minute quickstart before reading the full guide:

- `.lazytrails/docs/package/quickstart-5-min.md`
- `.lazytrails/docs/package/decision-tree.md`
- `.lazytrails/docs/package/common-recipes.md`

## What It Provides

- Prompt starters for new projects, existing repos, focused tasks, documentation work, audits, and continuation in a new chat.
- Hidden workflow support under `.lazytrails/` for planning, execution, drift control, validation, reviews, and handoffs.
- A dry-run-first installer that copies LazyTrails into a target repo without running Git commands.
- Managed `.gitignore` and `.codexignore` blocks so LazyTrails stays local-only and out of default Codex context.
- User-facing package and target validation through `doctor.py`, including package-boundary checks, prompt coverage, continuation safety, context budget checks, install-manifest verification, and Python tool syntax.
- Source-package integrity checks for workflow/skill schema, subagent-stack consistency, package manifests, CI templates, and release guardrails.
- Maintainer source-package validation and release ZIP tooling for maintaining this package.

## Repository Layout

```text
.
+-- .lazytrails/                 # Workflow engine, docs, templates, tools, tests, state, examples
+-- prompts/                     # User-facing prompt starters copied into target repos
+-- CHANGELOG.md                 # Package release history
+-- lazytrails-package.json      # Package metadata and validation contract
+-- LICENSE                      # Private/internal-use terms
+-- README.md                    # Source package overview
+-- VERSION                      # Current package version
```

## Requirements

- Python 3.10+
- PyYAML for source-package release validation that parses CI templates

LazyTrails is intentionally local-only. It is not meant to become part of a target application repo's tracked source unless you deliberately choose to track it.

Codex must not run Git commands while using LazyTrails workflows; the user handles version-control actions outside the workflow.

## Install Into a Target Repo

Run the installer from the extracted LazyTrails package root. The installer prints a dry run by default and does not run Git commands.

POSIX shell:

```text
python3 .lazytrails/tools/install-lazytrails.py /path/to/target-repo
python3 .lazytrails/tools/install-lazytrails.py /path/to/target-repo --apply
```

Windows PowerShell:

```text
py -3 .lazytrails/tools/install-lazytrails.py C:\path\to\target-repo
py -3 .lazytrails/tools/install-lazytrails.py C:\path\to\target-repo --apply
```

Dry runs do not create the target folder or write files. They print planned copy/ignore actions plus a manifest summary. Add `--show-manifest-preview` to a dry run to print the full JSON that would be written to `.lazytrails/install-manifest.json`.

The applied install copies only:

```text
prompts/
.lazytrails/
```

The installer excludes maintainer-only `.lazytrails/maintainer/` files, source runtime state, and package-development sessions from target installs. It initializes clean target state and sessions from templates.

It also creates or refreshes managed LazyTrails blocks in the target repo's `.gitignore` and `.codexignore`, then writes `.lazytrails/install-manifest.json` after successful install steps. The manifest records `schemaVersion: 1`, package name/version, install profile, selected prompt/workflow/skill values, warnings, managed installed file SHA256 records, and managed `.gitignore`/`.codexignore` block digests or skipped status.

Use `--selection-file PATH` to install a custom subset of prompts, workflows, and skills. The selection file must be JSON with `version: 1` and optional `prompts`, `workflows`, and `skills` arrays containing category-relative paths. Unknown keys, invalid schema, unsafe paths, directories, and missing selected files block install. Dependency and completeness issues print warnings and are also recorded in the manifest.

Existing target `prompts/` or `.lazytrails/` directories block applied installs unless `--overwrite` is provided with `--apply`. Existing `.lazytrails` workflow state, sessions, observations, output, references, or other user-generated artifacts require `--confirm-state-loss` with `--apply --overwrite`. For normal package updates, prefer `--apply --upgrade`, which replaces managed files, preserves local state, refreshes managed `.gitignore`/`.codexignore` blocks, and updates the install manifest. Add `--backup-existing` to create a timestamped local backup before upgrading.

Do not copy root source-package files such as `README.md`, `VERSION`, `CHANGELOG.md`, `LICENSE`, `lazytrails-package.json`, or `package-maintenance.gitignore` into a target application repo unless you intentionally want those package-maintenance files there.

## Installer example with a fake sample repo

Use a throwaway folder to preview the installer before applying it to a real repo.

```text
mkdir -p /tmp/sample-app
printf 'node_modules/\ndist/\n' > /tmp/sample-app/.gitignore
python3 .lazytrails/tools/install-lazytrails.py /tmp/sample-app
python3 .lazytrails/tools/install-lazytrails.py /tmp/sample-app --show-manifest-preview
python3 .lazytrails/tools/install-lazytrails.py /tmp/sample-app --apply
```

After apply, the sample repo contains `prompts/`, `.lazytrails/`, `.lazytrails/install-manifest.json`, a managed LazyTrails local-only `.gitignore` block, and a managed LazyTrails context-ignore block in `.codexignore`.

See `.lazytrails/examples/installer-fake-repo-example.md` for the full walkthrough.

## Validate a Target Install

From the target repo root:

```text
python3 .lazytrails/tools/doctor.py
python3 .lazytrails/tools/doctor.py --strict-target
python3 .lazytrails/tools/doctor.py --context-report
```

Windows PowerShell:

```text
py -3 .lazytrails/tools/doctor.py
py -3 .lazytrails/tools/doctor.py --strict-target
py -3 .lazytrails/tools/doctor.py --context-report
```

Use `--strict-target` to fail when LazyTrails source-package metadata was accidentally copied into a target application repo. Use `--context-report` to check workflow-state size and continuation context guidance.

Target validation warns, but does not fail, when `.lazytrails/install-manifest.json` is missing so older installs can still be checked. When the manifest is present, `doctor.py` validates its schema, managed file hashes, and managed `.gitignore`/`.codexignore` block digests.

## Validate an Extracted User Package

After extracting a user-facing LazyTrails package ZIP, validate the extracted package root before installing it into a target repo:

```text
python3 .lazytrails/tools/doctor.py --package --root /path/to/extracted/LazyTrails
```

Windows PowerShell:

```text
py -3 .lazytrails/tools/doctor.py --package --root C:\path\to\extracted\LazyTrails
```

Package validation checks the extracted package directory and fails if maintainer-only content such as `.lazytrails/maintainer/` is present. To audit the ZIP itself for a single `LazyTrails/` root, sorted entries, stable permissions, normalized timestamps, and manifest coverage, run `python3 .lazytrails/tools/check-integrity.py --audit-zip /path/to/LazyTrails.zip` before or after extraction. Directory validation and ZIP validation do not replace target install validation.

## Use LazyTrails

After installation, open `prompts/README.md` in the target repo and choose the smallest workflow that safely fits the work.

| Prompt | Use For |
| --- | --- |
| `prompts/new-project.md` | New local-first projects or projects missing approved design, architecture, implementation, and execution plans. |
| `prompts/existing-repo.md` | Existing repo discovery, repo maps, local AGENTS.md guidance, ticket intake, and full implementation handoffs. |
| `prompts/standard-task.md` | Medium-sized single-session ticket work with scope lock, approval, validation, review, and handoff. |
| `prompts/lightweight-task.md` | Tiny low-risk changes with narrow scope and no architecture, dependency, schema, public API, security, CI/CD, deployment, or broad-refactor impact. |
| `prompts/study-guide.md` | Documentation-first onboarding guides from repo-authored docs. |
| `prompts/documentation.md` | README, software docs, database docs, or documentation handoff verification. |
| `prompts/ci-security-test-audit.md` | Test-edge, backend security, frontend security, dependency, secret-scan, or CI-template audits. |
| `prompts/workflow-gap-review.md` | Review workflow-gap observations, sessions, token drift, lazy-loading gaps, and recommend LazyTrails package improvements. |
| `prompts/pr-review.md` | Review a PR, branch, completed task, or handoff with bounded read-only subagents. |
| `prompts/continue-active-workflow.md` | Resume active work from `.lazytrails/state/workflow-state.md` in a new chat. |

## Local-Only Rules

Installed LazyTrails files should stay out of version control in target repos:

```gitignore
# LazyTrails local-only package
prompts/
.lazytrails/
.codexignore

# Local-only Codex instructions
AGENTS.md
**/AGENTS.md
```

The installer manages the full marker-wrapped `.gitignore` and `.codexignore` blocks. Prefer the installer over manual copy/paste so the markers and policies stay consistent.

## Context governance

LazyTrails uses a canonical resume model. Routine continuation starts from `.lazytrails/state/workflow-state.md`, while `.lazytrails/load-map.yml`, `.lazytrails/context-map.md`, and `.codexignore` keep large, generated, archived, dependency, secret, binary, and full-lockfile context reference-only until it is needed.

## Source Package Maintenance

The root README, `.gitignore`, `.codexignore`, `package-maintenance.gitignore`, and `lazytrails-package.json` are part of the source-package maintenance policy. They describe and validate how this package is maintained, not what should be copied into every target application repo.

Run these checks before producing a source-package release:

```text
python3 .lazytrails/tools/check-integrity.py --release
python3 .lazytrails/maintainer/build-package-manifest.py --check
python3 -m unittest discover -s .lazytrails/tests
python3 .lazytrails/maintainer/build-release-zip.py
python3 .lazytrails/maintainer/audit-release-zip.py dist/LazyTrails-<VERSION>.zip
```

Windows PowerShell:

```text
py -3 .lazytrails/tools/check-integrity.py --release
py -3 .lazytrails/maintainer/build-package-manifest.py --check
py -3 -m unittest discover -s .lazytrails/tests
py -3 .lazytrails/maintainer/build-release-zip.py
py -3 .lazytrails/maintainer/audit-release-zip.py dist\LazyTrails-<VERSION>.zip
```

`build-release-zip.py` is maintainer-only release tooling under `.lazytrails/maintainer/`. It creates a deterministic release ZIP with a SHA256 sidecar and a single LazyTrails/ root, while excluding `.lazytrails/maintainer/`, source runtime state, package-development sessions, caches, and build artifacts from the user-facing ZIP. Audit the ZIP with `audit-release-zip.py` before distribution; the user-package `check-integrity.py --audit-zip <zip>` command can also verify single-root, manifest coverage, sorted entries, stable permissions, and normalized timestamps when maintainer tooling is not present.

After building the user-facing ZIP, run `check-integrity.py --audit-zip <zip>` against the archive, then extract it and run `doctor.py --package --root <extracted LazyTrails directory>` against the extracted package. Run `doctor.py` from a target repo only after installing LazyTrails there.

When package behavior, prompts, templates, tools, examples, tests, or release metadata change, update:

```text
VERSION
CHANGELOG.md
lazytrails-package.json
```

Useful maintainer references:

```text
.lazytrails/docs/package/workflow-map.md
.lazytrails/docs/package/user-guide.md
.lazytrails/docs/package/maintainer-guide.md
.lazytrails/docs/package/release-checklist.md
.lazytrails/docs/package/ci-variant-curation.md
.lazytrails/docs/package/session-review-gate.md
.lazytrails/workflows/standard-task-workflow.md
```

CI templates live under `.lazytrails/templates/ci/`. Use a stack-specific variant only when it matches the target repo closely enough to customize safely before activation.

## Distribution

This package currently uses private/internal-use terms in [LICENSE](LICENSE). Review or replace those terms before external distribution.


## Subagent workflow stacks

LazyTrails includes read-only subagent stacks for CI/security/test audit, documentation drift, existing-repo discovery, PR review, repo risk/modernization, and workflow-gap review. The main workflow prepares bounded packets and owns approval; subagents inspect only assigned context and return findings or context requests.
