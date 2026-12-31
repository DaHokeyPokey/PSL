# Import fixture corpus

Shared, sanitized source files for deck/card import tests (#132). Today the text,
CSV and XLSX parser tests, the dispatch test and the ManaBox, Moxfield and Archidekt
compatibility tests read them, and the resolver test reads `text/phone-names.txt` (#950).
API, PostgreSQL integration and Playwright upload tests (#111, #122, #125) can use them when they are added, referencing them by
path (`../backend/tests/fixtures/imports/` from `frontend/`) instead of keeping copies.

## Fixtures

Each file is read by the parser test named after its folder
(`tests/test_imports_text_parser.py`, `test_imports_csv_parser.py`,
`test_imports_xlsx_parser.py`) or by its provider's test (`test_imports_<provider>.py`).
`tests/test_imports_dispatch.py` also runs some of them through format dispatch.

```text
text/simple-deck.txt          quantity forms and a set/number hint
text/sections-deck.txt        Commander, Deck, Sideboard, Companion and Tokens headings
text/malformed-rows.txt       bad quantities, no name, no quantity, a broken printing hint
text/unicode-names.txt        accented and ligature card names
text/phone-names.txt          curly apostrophes and no-break spaces, as a phone copies them
csv/collection.csv            the generic collection
csv/reordered-columns.csv     the generic collection, other column order and aliases
csv/quoted-values.csv         commas, doubled quotes and a line break inside quotes
csv/duplicate-printings.csv   one printing on several rows, another printing, a name-only row
csv/malformed-rows.csv        bad quantities, a missing name, a bad Scryfall ID
tsv/collection.tsv            the generic collection, tab-separated
tsv/deck.tsv                  a Section column with a supported and an unknown value
xlsx/workbooks.py             builds the workbooks below in memory
xlsx/three-sheets.xlsx        `three_sheets()` saved to disk for the Playwright journey (#125)
providers/...                 see Provider exports
```

`csv/collection.csv`, `csv/reordered-columns.csv`, `tsv/collection.tsv` and the
single-sheet workbook hold the same collection; the tests check they parse the same.

## XLSX workbooks

Workbooks are built in memory with openpyxl by `xlsx/workbooks.py`, not committed as
binaries (decided in #102). The cells are fixed; ZIP timestamps are not, so compare
parsed rows, never bytes.

- `single_sheet()`: `csv/collection.csv` as one worksheet, numbers stored as numbers.
- `multi_sheet()`: a `Deck` sheet, a blank `Notes` tab and a `Sideboard ✓` sheet; the
  import must ask which sheet to read.
- `formula_cells()`: formulas without cached values, as openpyxl writes them.
- `three_sheets()`: `Collection` (card rows), `Decks` (deck names, which match no card)
  and `Wishlist` (no Quantity column), so the import must ask; no formulas.

Cases that need hand-made package XML (cached formula values, malformed or oversized
parts) stay inline in `tests/test_imports_xlsx_parser.py`. A Playwright upload test
that needs a file on disk saves one of these workbooks under `xlsx/` and notes it in
its commit message. `xlsx/three-sheets.xlsx` is the only one (`frontend/e2e/xlsx-import.spec.ts`,
#125); a parser test checks it still matches its builder. After changing the builder,
regenerate it from `backend/`:

```text
uv run python -c "from pathlib import Path; from tests.fixtures.imports.xlsx import workbooks; Path('tests/fixtures/imports/xlsx/three-sheets.xlsx').write_bytes(workbooks.three_sheets())"
```

## Required cases

| Case | Where |
| --- | --- |
| Exact Scryfall-ID row | `csv/collection.csv` line 5 (and its twins), `providers/scryfall-id-collection.csv` |
| Ambiguous name-only row | `text/simple-deck.txt` (`4 Lightning Bolt`), `csv/duplicate-printings.csv` line 6 |
| Duplicate printing | `csv/duplicate-printings.csv`, `csv/collection.csv` lines 2 and 6, `providers/scryfall-id-collection.csv` |
| Unsupported section | `text/sections-deck.txt` (Companion, Tokens), `tsv/deck.tsv` (Tokens), `multi_sheet()` (Tokens) |
| Unicode card name | `text/unicode-names.txt`, `csv/collection.csv` (`Jötun Grunt`) |
| Malformed row | `text/malformed-rows.txt`, `csv/malformed-rows.csv`, `formula_cells()` |
| Multi-sheet workbook | `multi_sheet()`, `three_sheets()` (`xlsx/three-sheets.xlsx`) |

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

Moxfield (#105). Tags, prices and timestamps are made up.

- `providers/moxfield/collection.csv`: collection CSV export.
- `providers/moxfield/copy-for-moxfield.txt`, `copy-for-arena.txt`,
  `copy-for-mtgo.txt`: the deck "Copy for ..." text formats.

Archidekt (#106), formats verified 2026-11-24 from public sources. Labels, prices and
IDs are made up.

- `providers/archidekt/text-export.txt`: Text export, current format with `[category]`
  and `^label^` blocks. The older format's lines stay inline in
  `tests/test_imports_archidekt.py`.
- `providers/archidekt/default-export.csv`: default CSV export. It has two collector
  number columns, so the CSV parser rejects it; the Text export is the supported format.

Scryfall ID (#132), not tied to one provider:

- `providers/scryfall-id-collection.csv`: a collection keyed only by Scryfall ID, with
  a finish column. The IDs are made up.

## Update rules

- Synthetic data only: no real user's collection or deck, no account IDs, emails,
  tokens, credentials, or private provider URLs.
- Card names, set codes, collector numbers and Scryfall IDs may be used as factual
  identifiers. No card art or other provider assets.
- Provider exports keep only the columns and structure the compatibility test needs.
  Note the export date and the provider in the fixture's commit message.
- Keep files small (tens of rows). Load-size data is generated in tests, not stored.
- Tests must never need live Scryfall or provider access.
- Add a fixture together with a test that parses it; list it here, and update the
  Required cases table when it adds or moves a case.
- Keep the generic collection's layouts in step: change all four or none.
- Changing a fixture changes every suite that reads it: run the parser, integration
  and Playwright import tests that use it.
