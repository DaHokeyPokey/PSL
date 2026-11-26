"""Imports from explicitly supported public provider URLs (#126).

Provider allowlist first: a link is only ever fetched through an adapter listed in
`registry.PROVIDERS`, which declares its exact hostnames and link shape. The shared
URL checks live in `adapter`, the one bounded HTTP fetch in `fetch`, and the single
entry point, `registry.import_from_provider_url`, returns the same `ParseResult` as
file and pasted imports. No code here fetches an arbitrary URL.
"""
