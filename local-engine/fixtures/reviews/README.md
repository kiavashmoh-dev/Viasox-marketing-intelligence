# Review fixtures

Two real reviews, written by hand as `REVIEW.json` in the form defined in the review skill's `references/report-format.md` ("The suggestions file"). Each report is copied beside its JSON as `<brief>.REVIEW.md`.

| Fixture | Report it came from | Brief the review read | Finished brief to place it on |
|---|---|---|---|
| `SOX-1840_COMP.REVIEW.json` | `Viasox Skills/comprehensive-review-workspace/iteration-3/sox-1840-ai-animation/review/REVIEW.md` (with `REVIEW-notes.md`) | `…/sox-1840-ai-animation/brief.txt` | `Batch Dec-1 — Claude briefs/.pipeline-dec1/content/content-SOX-1840_COMP.json` |
| `SOX-1844_ES.REVIEW.json` | `Viasox Skills/comprehensive-review-workspace/iteration-2/sox-1844-ai-drama/review/REVIEW.md` (with `REVIEW-notes.md`) | `…/sox-1844-ai-drama/brief.txt` | `Batch Dec-1 — Claude briefs/.pipeline-dec1/content/content-SOX-1844_ES.json` |

Row labels and `current` were copied from `brief.txt` by script, never typed. Each `proposed` is taken from the review's own fixed copy (`review/brief-fixed.txt`) where that copy has the row; the few picture changes the fixed copy lacks were written from the report's fix.

## Match counts against the content JSON

`python3 check_matches.py <REVIEW.json> <content JSON>`

| Fixture | Suggestions | Exact (label and `current`) | Label only | Not found |
|---|---|---|---|---|
| SOX-1840_COMP | 43 (18 findings) | 39 | 0 | 4 |
| SOX-1844_ES | 42 (16 findings) | 34 | 0 | 8 |

Every "not found" is a place outside the script table (Style + Character Spec, Socks, Cast, THE SOCK, Adaptation Note, TO CONFIRM BEFORE EXPORT, THREE EXPORTS, FACTS AND SOURCES (2)). They are kept on purpose: the helper shows them as advice with no Accept.

## Worth knowing when you build against them

- Silent rows: when a spoken row becomes silent (SOX-1844 S04 · 27, 31, 33), it is a `change-line` with `proposed: ""` plus a `change-visual`; a cut row is `remove-row`.
- SOX-1844's rank-1 finding is also "to rule": it is in `toRule` and `counts.toRule` is 1, although the report's counts line leaves that number out. Its fix under the first reading is empty (the report gives none).
- Neither report has a "Confirm before build" section, so `confirmBeforeBuild` is empty in both.
- Derived numbers the report says will change (word count, runtime, clip count) are not suggestions: the helper recomputes them after every change.
