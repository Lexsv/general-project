# Northline Retail ingestion corpus

The nine files in `positive/` form a reusable synthetic retail collection. They contain **30 physical PDF pages**, 22,603 extracted Unicode characters and 22,589 normalized characters in total (3,255 whitespace-delimited words). Use the same files for each strategy in Phase 4. Nothing here is seeded into the application.

| File | Contents | Extracted characters | Normalized characters |
| --- | --- | ---: | ---: |
| northline-field-manual.pdf | 30 ordered A4 pages, each covering a distinct branch procedure with actions, evidence, exceptions and a handover table | 21,379 | 21,379 |
| store-directory.md | Two stores, headings, opening-hours table, nested lists and fenced sample text | 310 | 310 |
| README | Collection notes with an extensionless filename | 101 | 101 |
| handover.txt | Shift notes, long sentence, UTF-8 BOM, CRLF, excess blank lines, Unicode in four scripts, and a removable control character | 307 | 297 |
| service.ts | Pickup window function, type signature, comment and CRLF | 122 | 118 |
| stock.js | Available-stock function | 89 | 89 |
| returns.py | Annotated return-eligibility function and indentation | 115 | 115 |
| Branch.java | Branch record and pickup-bay method | 90 | 90 |
| Store.kt | Inventory count function | 90 | 90 |

Counts use the ingestion API's code-point convention and the locally tested MuPDF extractor. Page labels in the UI are separate from document text. The original nine files occupy 98,559 bytes in this edition.

## Negative fixtures

| Fixture under `negative/` | Expected result |
| --- | --- |
| empty.txt, unsupported.xyz | File validation rejects the selection |
| duplicate.md | Upload store-directory.md first. The duplicate is rejected even with a different name |
| corrupt.pdf | Accepted for processing, then marked Failed with a PDF diagnostic |
| image-only.pdf | One page of graphics with no text layer. Failed, OCR required |
| invalid.txt | Invalid UTF-8 sequence. Failed with encoding guidance |
| oversized.txt, long.txt | One byte above the upload limit and one character above the extraction limit, respectively |
| requests.json | Unsafe request filenames and two boundary-payload descriptions |

Run `node examples/knowledge-base/generate.mjs --large-negatives` to regenerate the 8,388,609-byte upload and 1,000,001-character preflight cases. The integration suite constructs these in its temporary workspace. Unsafe names are supplied as request metadata. Keep them out of filesystem paths.

The full generator uses the existing pdfmake package to rebuild the synthetic samples. Use the supplied PDF for byte-identity checks because rebuilding can change PDF file metadata. Neither fixture generation nor test execution needs a provider account.
