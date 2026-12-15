# Local test data for the engine

This folder holds what the engine's tests and its stand-in ("fake") mode run on:

- `briefs/<TASK>/` : finished briefs as the writing skills wrote them (`content.json`, `doc.json`, `week.json`), copied from a week's pipeline folder. `briefs/README.md` says which ones and from where.
- `reviews/<TASK>.REVIEW.json` and `.REVIEW.md` : real reviews in the suggestions-file form. `reviews/README.md` says where each came from.
- `docx/` : a brief that went through Google Docs and back, for the import test.

**None of these are in the repository.** The repository is public, and these are real briefs and real review notes, so `.gitignore` keeps them on the Mac. On a fresh copy of the repository the tests (`py/test_brief_ops.py`, `test/smoke.mjs`) and the stand-in mode need them put back by hand, following the two README files above. The real engine needs none of them.
