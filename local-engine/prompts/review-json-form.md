## The suggestions file (when the review is run from the app)

`REVIEW.json`, beside the report, when the caller asks for it. It carries everything the report says, in a form a program can place on rows:

```json
{"brief": "", "format": "", "product": "", "depth": "default|deep",
 "verdict": "", "verdictWhy": "", "labelled": "", "reads": "",
 "counts": {"rank1": 0, "rank2": 0, "polish": 0, "toRule": 0, "keptByRule": 0},
 "confirmBeforeBuild": [{"fact": "", "rows": [""], "check": ""}],
 "suggestions": [{"id": "s1", "group": "f1", "rank": 1,
   "source": "CMO|reviewer|strategist|review agent|other|first questions|new",
   "kind": "change-line|change-visual|change-overlay|add-row|remove-row|instruction",
   "row": "", "afterRow": "", "field": "line|shot|overlay",
   "current": "", "proposed": "", "instruction": "",
   "title": "", "why": "",
   "feedback": {"ledger": "", "item": "", "who": "", "date": "", "quote": ""}}],
 "toRule": [{"place": "", "readings": ["", ""], "default": "", "fixes": ["", ""]}],
 "keptByRule": [{"line": "", "rule": ""}],
 "holdsUp": [{"what": "", "item": ""}]}
```

Rules:

- One suggestion per row and field. A finding that touches four rows is four suggestions that share one `group`; `title`, `why`, `rank`, `source` and `feedback` repeat on each.
- `row` is the row's exact label in the brief; `afterRow` is the label an `add-row` follows. A place outside the script table (a spec cell) is named as the report names it, with no `field`.
- `current` is copied exactly from the brief: the row's words in that field (empty for `add-row`).
- `proposed` is the whole new text of the field, never a fragment or a diff. For `add-row` it fills the cell `field` names (the spoken line, or the picture of a silent row); the other cells go in `instruction`.
- Hooks are rows like any other: a rewritten hook is `change-line` on the hook's row.
- A rework with no line to give is `instruction`, one per row it concerns, with no `proposed`.
- `feedback` is left out when the finding cites no item.
- Every rank-1, rank-2 and polish finding of the report appears. Nothing appears that the report does not say.
- The counts equal the report's counts line.

