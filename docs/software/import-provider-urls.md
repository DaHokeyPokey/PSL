# Provider URL imports

PSL's import preview reads decks and collections from a file or pasted text. #126 added a framework for one more source: a public deck link from a supported site. No site is supported yet. Moxfield (#127) and Archidekt (#128) were checked on 2026-11-26. Neither has an acceptable way to read a public deck, so no adapter ships.

Moxfield and Archidekt exports already work as a file or pasted text (#105, #106).

## The framework (#126)

The code is in `backend/app/modules/imports/providers/`:

- `adapter.py`: the `ProviderAdapter` contract and `check_url`, the shared URL checks.
- `fetch.py`: `fetch_payload`, the one bounded HTTP fetch.
- `registry.py`: `PROVIDERS`, the allowlist of adapters, and `import_from_provider_url`, the one entry point.

`PROVIDERS` is empty. A link that fails `check_url` gets `import_invalid_provider_url` (422) first. Every link that passes `check_url` is rejected with `import_unsupported_provider` (422): "Links from this site are not supported. Import a file or pasted text."

`import_from_provider_url(url, kind=...)` does this, in order:

1. Runs `check_url` on the link.
2. Picks the adapter whose `hosts` contain the link's exact hostname. There are no wildcards and no suffix matching.
3. Rejects a link with a query key outside the adapter's `query_keys`, or a path the adapter's `identifier` does not accept, with `import_invalid_provider_url` (422).
4. Fetches the payload with `fetch_payload`.
5. Parses it off the event loop into the same `ParseResult` as file and pasted imports, then checks the row count with `limits.check_row_count`.

`check_url` runs on every pasted link and on every URL an adapter asks to fetch. It accepts only `https` on the default port, with a hostname that is not an IP address, no userinfo and no fragment. Anything else gets `import_invalid_provider_url` (422).

`fetch_payload` fetches only from the adapter's own `hosts`. It never follows a redirect: a 3xx is a failure, like any status other than 200. It asks for an uncompressed body and accepts only the adapter's `content_types`. Its bounds are code constants in `providers/fetch.py`:

| Constant | Value | What it bounds |
| --- | --- | --- |
| `CONNECT_TIMEOUT_SECONDS` | `5.0` | Connecting |
| `READ_TIMEOUT_SECONDS` | `10.0` | Each read |
| `TOTAL_TIMEOUT_SECONDS` | `30.0` | One whole attempt, request and body |
| `MAX_RESPONSE_BYTES` | `limits.MAX_FILE_BYTES` (5 MiB) | The body. A larger one fails with `import_too_large` (413). |
| `MAX_RETRIES` | `1` | One retry, only after a connect error, a timeout, or a status in `RETRY_STATUSES` |
| `RETRY_STATUSES` | `502`, `503`, `504` | The statuses that are retried |
| `USER_AGENT` | `PSL-import/1` | The User-Agent sent to every provider. Generic on purpose: no contact details. |

Any other fetch failure gets `import_provider_unavailable` (502). The fetch logs name the provider and the outcome, never the URL or the payload.

No route calls `import_from_provider_url` yet. The import preview routes in `backend/app/modules/imports/routes.py` take files and pasted text only. Links become a preview source in #129.

## How a provider is checked

#127 and #128 set the same rule. Before an adapter is built, verify the provider's current public deck URL shape and an officially documented or otherwise acceptable way to read a public deck. Do not build against an undocumented private endpoint. If no stable, appropriate public method exists, stop and document it here.

Each provider below lists its sources. Unofficial sources are marked, and so is anything that could not be confirmed (unverified).

## Moxfield (#127)

Verified 2026-11-26. Verdict: no acceptable method, no adapter.

- URL shape: `https://moxfield.com/decks/<id>`, where `<id>` is a 22-character URL-safe id.
- Hosts: `moxfield.com`. `www.moxfield.com` is also in use. Whether it redirects to `moxfield.com` is unverified.
- Documented retrieval: none. Moxfield has no public API. A Moxfield co-owner wrote "We do not have a public API" in Cockatrice issue #4068 (October 2020), with no promise of stability.
- Private API: `api2.moxfield.com` is private and gated. moxfield-public issue #143 (November 2025) describes a User-Agent whitelisted by Moxfield support that still hits Cloudflare and reCAPTCHA. The unofficial mtg_parser package says access means asking support@moxfield.com for a custom User-Agent.
- Terms: unverified. The terms of service, help and FAQ pages returned 403 (bot protection). mtg_parser (unofficial) says the terms prohibit scraping.
- Rate limits: no official rate limits found.
- Verdict: the only ways to read a deck are undocumented or gated. That is not an acceptable documented method (D-035).

Sources:

- Cockatrice issue #4068: https://github.com/Cockatrice/Cockatrice/issues/4068
- moxfield-public issue #143: https://github.com/moxfield/moxfield-public/issues/143
- Moxfield on GitHub: https://github.com/moxfield
- mtg_parser (unofficial): https://pypi.org/project/mtg_parser/
- Terms of service (returned 403, text unverified): https://moxfield.com/help/terms-of-service

## Archidekt (#128)

Verified 2026-11-26. Verdict: not acceptable, no adapter.

- URL shape: `https://archidekt.com/decks/<numeric id>`, optionally followed by `/<slug>`.
- Hosts: `archidekt.com`, the bare domain. `www.archidekt.com` is unverified. `websockets.archidekt.com` also appears in the search index, so an adapter must list exact hosts and never accept every `archidekt.com` subdomain. The framework already matches exact hostnames only.
- Documented retrieval: none. A forum user speaking for the team ("michael") wrote in thread 2832338: "You're more than welcome to use our API ... The deck endpoint in particular doesn't really change all that much". In thread 40353 the same user wrote "our API is open and public (as far as reading is concerned)", asked for a link back to Archidekt, and said they may "lock the API down". Their staff role is unverified.
- Deck endpoint: `/api/decks/<id>/`, from third-party sources. Unverified.
- Terms: the Terms of Use at `https://archidekt.com/terms`, effective 2018-09-07, forbid automated searches, requests and queries, and reverse engineering. They limit use to personal, non-commercial use.
- robots.txt does not disallow `/api/`. That does not grant permission.
- Rate limits: informal only. Forum thread 19112643 says 40 requests a minute. Thread 9724958 says about 80 per 60 seconds. Neither is official.
- Verdict: informal forum permission does not count while the written Terms of Use forbid automated queries. Not acceptable (D-036).

Sources:

- Forum thread 2832338 (team member, role unverified): https://archidekt.com/forum/thread/2832338
- Forum thread 40353 (team member, role unverified): https://archidekt.com/forum/thread/40353
- Forum thread 19112643 (informal rate limit, unofficial): https://archidekt.com/forum/thread/19112643
- Forum thread 9724958 (informal rate limit, unofficial): https://archidekt.com/forum/thread/9724958
- Terms of Use: https://archidekt.com/terms
- FAQ: https://archidekt.com/faq
- robots.txt: https://archidekt.com/robots.txt

## What ships, and what would change it

No adapter ships. `PROVIDERS` stays empty, and #127 and #128 stay open.

- Moxfield: written approval from Moxfield support, and a User-Agent they grant to PSL.
- Archidekt: written confirmation from Archidekt that automated reads are allowed despite the 2018 Terms of Use.

With that in hand, check the provider again, update its section here with the new date, and build the adapter on the framework. Two framework limits matter then:

- `fetch_payload` sends the one shared `USER_AGENT`, and an adapter cannot set its own. A granted Moxfield User-Agent needs a change in `fetch.py`.
- The framework has no rate limit: it only retries once. A provider limit, such as Archidekt's informal 40 requests a minute, would need one.

## Before #129 makes a provider reachable

`fetch.py` keeps the URL out of its own logs, but httpx logs each request URL at INFO on the `httpx` logger. Nothing in `backend/app` sets a level for the `httpx` or `httpcore` loggers today. Before any provider is listed in `PROVIDERS` and a route calls `import_from_provider_url`, #129 must check the effective log level and redaction for those loggers, or quiet them for provider fetches (AID-061, CR-001).
