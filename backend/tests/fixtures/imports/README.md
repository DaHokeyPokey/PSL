# Import fixture corpus

Shared, sanitized source files for deck/card import tests (#132). Backend parser,
resolver, API and PostgreSQL integration tests read them from here. Playwright
upload tests reference the same files by path (`../backend/tests/fixtures/imports/`
from `frontend/`) instead of keeping copies.

## Layout

Fixtures are added with the parser or provider work that needs them (S6.2-S6.3):

```text
text/       pasted text and .txt decks
csv/        generic CSV collections and decks
tsv/        tab-separated exports
xlsx/       workbooks (single sheet, multi-sheet, formula cells)
providers/  minimal provider export shapes (ManaBox, Moxfield, Archidekt, Scryfall-ID)
```

Across the corpus, keep at least one each of: exact Scryfall-ID row, ambiguous
name-only row, duplicate printing, unsupported section, Unicode card name, and
malformed row.

## Provider exports

ManaBox (#104), column layouts verified 2026-11-24 from public sources (ManaBox does
not publish its export columns). Values, IDs, prices, binders and timestamps are made up.

- `providers/manabox-collection.csv`: collection export, current 20-column layout.
- `providers/manabox-collection-legacy.csv`: older 18-column collection layout (no
  Signed, no Proxy).
- `providers/manabox-binder.csv`: binder/list export, 18 columns (no Binder Name, no
  Binder Type).
- ManaBox decks export as Arena-style text; `tests/test_imports_manabox.py` keeps
  those lines inline.

Archidekt (#106), formats verified 2026-11-24 from public sources. Labels, prices and
IDs are made up.

- `providers/archidekt/text-export.txt`: Text export, current format with `[category]`
  and `^label^` blocks. The older format's lines stay inline in
  `tests/test_imports_archidekt.py`.
- `providers/archidekt/default-export.csv`: default CSV export. It has two collector
  number columns, so the CSV parser rejects it; the Text export is the supported format.

## Rules

- Synthetic data only: no real user's collection or deck, no account IDs, emails,
  tokens, credentials, or private provider URLs.
- Card names, set codes, collector numbers and Scryfall IDs may be used as factual
  identifiers. No card art or other provider assets.
- Provider exports keep only the columns and structure the compatibility test needs.
  Note the export date and the provider in the fixture's commit message.
- Keep files small (tens of rows). Load-size data is generated in tests, not stored.
- Tests must never need live Scryfall or provider access.
- XLSX (decided in #102): `tests/test_imports_xlsx_parser.py` builds workbooks in
  memory with openpyxl and rewrites ZIP entries for malformed, formula and
  oversized cases, so `xlsx/` holds no committed binaries yet. A Playwright upload
  test that needs a file on disk (#125) adds one small workbook here, generated
  with openpyxl and noted in its commit message.
- Changing a fixture changes every suite that reads it: run the parser, integration
  and Playwright import tests that use it.
