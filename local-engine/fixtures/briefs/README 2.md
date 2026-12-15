# Brief fixtures (for `py/test_brief_ops.py`)

Copied read-only from the real batches. `content.json` = the batch's `content/content-<TASK>.json`; `doc.json` = its `briefs/<n>-<TASK>.json`, byte for byte.

| Task | Kind | Batch | week.json |
|---|---|---|---|
| SOX-1844_ES | drama (185 rows) | Dec-1 | the Dec-1 week (`Viasox Skills/weekly-scripts-workspace/tool-test-2/rebuild-dec1/week.json`; the batch folder itself has none) |
| SOX-1840_COMP | animation (multi-row hooks) | Dec-1 | same |
| SOX-1826_ACS | ailifestyle (104 rows) | Dec-1 | same |
| SOX-1837_ACS | editing, promo (BODY starts at 4, has BODY 4A) | Dec-1 | same |
| SOX-1825_ES | drama | Nov-24 | made from the Nov-24 checker's settings (`tools/check24.py`) |
| SOX-1834_ES | editing, evergreen | Nov-24 | same |

`SOX-1834_ES/REVIEW.handmade.json`: eight hand-made suggestions for test 9. `../docx/SOX-1738_COMP_Evergreen (google-docs).docx`: a brief that went through Google Docs (from the Dec-8 revisions' uploads), for the import-docx test.
