## The suggestions file (when the review is run from the app)

`REVIEW.json`, beside the report. It carries everything the report says, in a form a program can place on the brief and try on a copy of it. This is the form to write; where the installed skill's own section on this file differs, this form wins.

```json
{"brief": "", "format": "", "product": "", "depth": "default|deep",
 "verdict": "", "verdictWhy": "", "labelled": "", "reads": "",
 "counts": {"rank1": 0, "rank2": 0, "polish": 0, "toRule": 0, "keptByRule": 0},
 "confirmBeforeBuild": [{"fact": "", "rows": [""], "check": ""}],
 "suggestions": [{"id": "s1", "group": "f1", "rank": 1,
   "source": "CMO|reviewer|strategist|review agent|other|first questions|new",
   "kind": "change-line|change-visual|change-overlay|add-row|remove-row|change-place|instruction",
   "row": "", "afterRow": "", "field": "line|shot|overlay", "place": "",
   "current": "", "proposed": "",
   "cells": {"shot": "", "line": "", "overlay": ""},
   "instruction": "",
   "title": "", "why": "",
   "feedback": {"ledger": "", "item": "", "who": "", "date": "", "quote": ""}}],
 "toRule": [{"place": "", "readings": ["", ""], "default": "", "fixes": ["", ""]}],
 "keptByRule": [{"line": "", "rule": ""}],
 "holdsUp": [{"what": "", "item": ""}],
 "gate": {"checkerRun": true, "problemsBefore": 0, "problemsAfter": 0, "groupsComplete": true, "withdrawn": []}}
```

Rules:

- One suggestion per row and field, and one per place outside the table. A finding that touches four rows is four suggestions that share one `group`; `title`, `why`, `rank`, `source` and `feedback` repeat on each.
- `row` is the row's exact label in the brief; `afterRow` is the label an `add-row` follows.
- `current` is copied exactly from the brief: the row's words in that field (empty for `add-row`).
- `proposed` is the whole new text of the field, never a fragment or a diff.
- `add-row` is one suggestion for the whole new row: `cells` holds all three cells. `cells.shot` (the picture) is never empty and is written in the brief's own picture format, as the rows around it are; `cells.line` is empty for a silent row; `cells.overlay` is empty for none. `field` names the cell the finding is about and `proposed` repeats that cell, for older readers. An `add-row` without a picture is not placed: the app shows it as advice only.
- `change-place` changes words in a named place outside the script table (a note, an export list, the spec, Cast, Sets, a Strategy field). `place` is the place's `placeId` from `PLACES.json` in this folder, `row` is its `name` from the same file, `current` is the exact words to replace, copied from that place's `text` and found there exactly once (it may be part of the place), and `proposed` is their replacement, nothing more. No `field`.
- The app recounts the stated runtime, spoken words, clips and scenes and renumbers rows by itself after every change: write no suggestion for those figures.
- A finding that changes a word, a name, a title, a term, another count or a timing has one suggestion for every place in the brief that states it (rows and places alike), all in one `group`. A changed title or quoted line is changed wherever the brief quotes it.
- `instruction` is only for a fix that truly has no text to give (a fact to confirm, a library check): one per row it concerns, with no `proposed`. Every other fix gives its words.
- Hooks are rows like any other: a rewritten hook is `change-line` on the hook's row.
- Every new or changed cell keeps the limits the brief's checker sets on a cell (stated in the prompt above as numbers, where they can be read). A cell marked as the strategist's own in `AUTHORED.json` may be the subject of a suggestion; say in `why` that the words are hers.
- `feedback` is left out when the finding cites no item.
- Every rank-1, rank-2 and polish finding of the report appears. Nothing appears that the report does not say.
- The counts equal the report's counts line.
- `gate` is what the review's own close found: whether the checker was run on the brief with every suggestion applied (`checkerRun`), its problem counts before and after (`problemsBefore`, `problemsAfter`), whether every group carries every place its change touches (`groupsComplete`), and the ids of suggestions withdrawn because they could not be made safe (`withdrawn`). The engine runs its own check after the review; this block is the review's account, not the proof.
