/**
 * Dev only: a built-in sample brief (a short invented drama, 15 rows) and a
 * sample review (six suggestions, one of each kind), answered by a stand-in
 * client that changes the sample in memory the way the engine would. The
 * dev page uses it with ?sample=1 so the editor can be looked at with no
 * engine running. Everything in it is invented; no real names.
 *
 * The stand-in derives the written script from the rows exactly as the
 * engine does (every spoken beat, in order), renumbers beats within their
 * scene, and keeps an undo history.
 */

import { EngineError } from '../engine/engineErrors';
import type {
  Brief,
  BriefOp,
  BriefRow,
  ProgressEvent,
  RegenRequest,
  RegenResult,
  Review,
  ReviewSuggestion,
  SuggestionAction,
  SuggestionResult,
} from '../engine/engineTypes';
import type { EditorClient } from './editorClient';
import { normaliseWords, splitSpeaker, suggestionField } from './editorFormat';

export const SAMPLE_BRIEF_ID = 'sample-brief';
export const SAMPLE_REVIEW_ID = 'sample-review';

type Cells = Pick<BriefRow, 'label' | 'kind' | 'shot' | 'line' | 'overlay'>;

const SAMPLE_ROWS: Cells[] = [
  {
    label: 'SCENE 1 — KITCHEN',
    kind: 'scene',
    shot: 'A small kitchen with a window over the sink; a table set for two; worn slippers by the back door.',
    line: '',
    overlay: '',
  },
  { label: 'S01 · 01', kind: 'beat', shot: 'AI · KITCHEN · ROSE lowers herself onto a chair, one hand on the table edge · SYNC', line: 'ROSE: Give me a minute, love.', overlay: '' },
  { label: 'S01 · 02', kind: 'beat', shot: 'AI · KITCHEN · LENA turns from the counter, a mug in each hand · SYNC', line: 'LENA: You said that at the market too.', overlay: '' },
  { label: 'S01 · 03', kind: 'beat', shot: "AI · KITCHEN · close on ROSE's ankles, puffy above her shoes, a deep sock line pressed into the skin · SILENT", line: '', overlay: 'SWOLLEN, ACHING ANKLES' },
  { label: 'S01 · 04', kind: 'beat', shot: 'AI · KITCHEN · ROSE waves it away, not meeting her eyes · SYNC', line: "ROSE: It's nothing. My feet just ache after standing.", overlay: '' },
  { label: 'S01 · 05', kind: 'beat', shot: 'AI · KITCHEN · LENA sets the mugs down and sits across from her · SYNC', line: 'LENA: Mum, you left the market after ten minutes.', overlay: '' },
  { label: 'S01 · 06', kind: 'beat', shot: 'AI · KITCHEN · ROSE rubs the groove above one ankle · SYNC', line: 'ROSE: The socks dig in. Every pair I own.', overlay: '' },
  { label: 'S01 · 07', kind: 'beat', shot: 'AI · KITCHEN · LENA leans in · SYNC', line: 'LENA: Then why do you keep buying the same ones?', overlay: '' },
  { label: 'S01 · 08', kind: 'beat', shot: 'AI · KITCHEN · ROSE shrugs · SYNC', line: "ROSE: Because they're the only ones the shop has.", overlay: '' },
  {
    label: 'SCENE 2 — LIVING ROOM',
    kind: 'scene',
    shot: 'A lamp-lit living room; an armchair, a footstool, a small parcel on the coffee table.',
    line: '',
    overlay: '',
  },
  { label: 'S02 · 01', kind: 'beat', shot: 'AI · LIVING ROOM · LENA puts the parcel in ROSE\'s lap · SYNC', line: 'LENA: Try these. No elastic band at the top.', overlay: '' },
  {
    label: 'S02 · 02',
    kind: 'beat',
    shot: 'REAL · close on hands rolling an EasyStretch crew sock over a swollen ankle, the top lying flat · SILENT',
    line: '',
    overlay: 'STRETCHES TO 30"',
  },
  { label: 'S02 · 03', kind: 'beat', shot: 'AI · LIVING ROOM · ROSE flexes her foot on the footstool, surprised · SYNC', line: "ROSE: Oh. I can't even feel the top.", overlay: '' },
  { label: 'S02 · 04', kind: 'beat', shot: 'AI · LIVING ROOM · LENA grins and picks up her car keys · SYNC', line: "LENA: Good. Then you're walking the whole market with me.", overlay: '' },
  { label: 'S02 · 05', kind: 'beat', shot: 'AI · LIVING ROOM · ROSE stands, steady, and reaches for her coat · SYNC', line: 'ROSE: The whole market.', overlay: 'VIASOX EASYSTRETCH · LINK BELOW' },
];

function sampleSuggestions(): ReviewSuggestion[] {
  return [
    {
      id: 's1',
      group: 'f1',
      rank: 1,
      source: 'CMO',
      kind: 'change-line',
      rowId: 'r7',
      row: 'S01 · 06',
      field: 'line',
      title: 'The pain is a sock mark, not the ache she lives with',
      current: 'ROSE: The socks dig in. Every pair I own.',
      proposed: 'ROSE: Every pair I own squeezes, and the ache follows me all the way home.',
      why: 'The turn of the scene rests on a symptom. The ache and the outing she cuts short are the cost a viewer recognises as her own.',
      feedback: {
        ledger: 'pain points',
        item: '3',
        who: 'head of marketing',
        date: '2026-10-14',
        quote: 'Lead with the real pain and what it costs her, never the sock mark.',
      },
      state: 'open',
    },
    {
      id: 's2',
      group: 'f2',
      rank: 2,
      source: 'reviewer',
      kind: 'change-visual',
      rowId: 'r12',
      row: 'S02 · 02',
      field: 'shot',
      title: 'The proof picture does not show what the line promises',
      current: 'the top lying flat',
      proposed: 'the top resting flat with no band, the skin beneath unmarked when it is rolled back down',
      why: 'The next line says she cannot feel the top. The picture should prove it.',
      state: 'open',
    },
    {
      id: 's3',
      group: 'f3',
      rank: 3,
      source: 'new',
      kind: 'change-overlay',
      rowId: 'r12',
      row: 'S02 · 02',
      field: 'overlay',
      title: 'The caption leaves out the feature the scene is about',
      current: 'STRETCHES TO 30"',
      proposed: 'STRETCHES UP TO 30" · NO ELASTIC BAND',
      why: 'The scene turns on the band; the caption names only the stretch.',
      state: 'open',
    },
    {
      id: 's4',
      group: 'f4',
      rank: 2,
      source: 'strategist',
      kind: 'add-row',
      afterRowId: 'r9',
      afterRow: 'S01 · 08',
      field: 'line',
      title: 'The scene ends before the daughter decides to act',
      current: '',
      proposed: 'LENA: Then I am finding you a pair that lets you stay.',
      instruction: 'Close single of LENA, SYNC; no on-screen text.',
      why: 'Without her decision the cut to the parcel feels like a jump.',
      feedback: {
        ledger: 'ai-drama',
        item: '7',
        who: 'strategist',
        date: '2026-11-25',
        quote: 'Every scene change needs a reason the viewer heard.',
      },
      state: 'open',
    },
    {
      id: 's5',
      group: 'f5',
      rank: 3,
      source: 'new',
      kind: 'remove-row',
      rowId: 'r6',
      row: 'S01 · 05',
      field: 'line',
      title: 'A line the scene does not need',
      current: 'LENA: Mum, you left the market after ten minutes.',
      why: 'S01 · 02 already says she left the market; the repeat slows the scene.',
      state: 'open',
    },
    {
      id: 's6',
      group: 'f6',
      rank: 2,
      source: 'CMO',
      kind: 'instruction',
      rowId: 'r11',
      row: 'S02 · 01',
      field: 'line',
      title: 'The product arrives as a negative',
      current: 'LENA: Try these. No elastic band at the top.',
      instruction: 'Say what the sock does for her ankle, in her daughter’s words: it stretches to fit and stays up without squeezing.',
      why: 'The first words about the sock should be the benefit she will feel.',
      state: 'open',
    },
  ];
}

function sampleReview(): Review {
  return {
    id: SAMPLE_REVIEW_ID,
    briefId: SAMPLE_BRIEF_ID,
    depth: 'default',
    status: 'done',
    progress: ['Read the brief', 'Checked the hooks', 'Checked the product facts', 'Wrote the suggestions'],
    error: null,
    verdict: 'Ready after the fixes below',
    verdictWhy:
      'The scene is clear and the turn lands, but its pain is a sock mark where it should be the ache she lives with, and the product first arrives as a negative.',
    labelled: 'problem-aware',
    reads: 'problem-aware',
    counts: { rank1: 1, rank2: 3, polish: 2, toRule: 1, keptByRule: 1 },
    confirmBeforeBuild: [
      { fact: 'The EasyStretch pattern shown in S02 · 02 is sold in crew length.', rows: ['S02 · 02'], check: 'Check the product page before the shoot.' },
      { fact: 'The caption’s stretch figure matches the product page.', rows: ['S02 · 02'], check: 'Compare with the product facts.' },
    ],
    suggestions: sampleSuggestions(),
    toRule: [
      {
        place: 'Script, S01 · 07 to S01 · 08',
        readings: ['A light exchange that shows how stuck she is.', 'A daughter scolding her mother, which can read as unkind.'],
        default: 'Reading 1: the lines stay.',
        fixes: ['', 'Soften S01 · 07 to a question asked with a smile.'],
      },
    ],
    keptByRule: [{ line: 'LENA: Try these. No elastic band at the top.', rule: 'product truth (the one literal negative benefit)' }],
    holdsUp: [{ what: 'One viewer, one problem: her aching feet cut her outings short.' }],
    reportMarkdown: '',
  };
}

// ─── The stand-in ───────────────────────────────────────────────────────────

/** Dev controls the sample page can flip. */
export const sampleControls = {
  /** Every call fails as if the engine had stopped. */
  offline: false,
};

const SAVE_MS = 350;
const WRITE_MS = 1_600;

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      reject(new DOMException('Aborted', 'AbortError'));
    });
  });
}

function wordsOf(text: string): number {
  return text.trim() ? text.trim().split(/\s+/).length : 0;
}

/** Relabels beats within their scene and scenes in order, as the engine does. */
function relabel(rows: BriefRow[]): BriefRow[] {
  let scene = 0;
  let beat = 0;
  return rows.map((r) => {
    if (r.kind === 'scene') {
      scene += 1;
      beat = 0;
      const rest = r.label.replace(/^SCENE\s+\d+/, '').trim();
      return { ...r, label: `SCENE ${scene} ${rest}`.trim() };
    }
    if (r.kind === 'beat') {
      beat += 1;
      return { ...r, label: `S${String(Math.max(scene, 1)).padStart(2, '0')} · ${String(beat).padStart(2, '0')}` };
    }
    return r;
  });
}

function build(rows: BriefRow[], canUndo: boolean, version: number): Brief {
  const labelled = relabel(rows);
  const script = labelled.filter((r) => r.kind === 'beat' && r.line.trim()).map((r) => ({ rowId: r.id, text: r.line }));
  const words = script.reduce((n, l) => n + wordsOf(splitSpeaker(l.text).text), 0);
  const silent = labelled.filter((r) => r.kind === 'beat' && !r.line.trim()).length;
  const runtime = Math.round((words / 160) * 60 + silent * 2);
  const warnings = labelled
    .filter((r) => r.kind === 'beat' && /\bno elastic band\b/i.test(r.line))
    .map((r) => ({ rowId: r.id, level: 'judge', text: `${r.label}: the product's first spoken words are a negative.` }));
  return {
    id: SAMPLE_BRIEF_ID,
    name: 'SAMPLE-0001_ES',
    title: 'SAMPLE-0001_ES',
    formatId: 'ai-drama',
    product: 'Viasox EasyStretch™ Socks',
    productCode: 'ES',
    origin: 'batch',
    rows: labelled,
    script,
    facts: { words, runtime, clips: labelled.filter((r) => r.kind === 'beat').length },
    warnings,
    canUndo,
    version,
    updatedAt: new Date().toISOString(),
  };
}

/** A stand-in for the engine, answering from the sample in memory. */
export function createSampleClient(): EditorClient {
  let nextId = SAMPLE_ROWS.length + 1;
  let rows: BriefRow[] = SAMPLE_ROWS.map((r, i) => ({ id: `r${i + 1}`, ...r }));
  const history: BriefRow[][] = [];
  let version = 0;
  const review = sampleReview();
  let suggestions = review.suggestions ?? [];

  const current = () => build(rows, history.length > 0, version);
  const guard = () => {
    if (sampleControls.offline) throw new EngineError('offline');
  };
  const snapshot = () => {
    history.push(rows);
    version += 1;
  };
  const rowOf = (id: string) => {
    const r = rows.find((x) => x.id === id);
    if (!r) throw new EngineError('not_found', 'That row is not in the brief any more.');
    return r;
  };
  const edit = (id: string, patch: Partial<BriefRow>) => {
    rows = rows.map((r) => (r.id === id ? { ...r, ...patch } : r));
  };
  const insert = (after: string, cells: Partial<BriefRow>): string => {
    const at = rows.findIndex((r) => r.id === after);
    if (at === -1) throw new EngineError('not_found', 'That row is not in the brief any more.');
    const id = `r${nextId++}`;
    const anchor = rows[at];
    const kind = anchor.kind === 'scene' || anchor.kind === 'beat' ? 'beat' : anchor.kind;
    const row: BriefRow = { id, label: '', kind, shot: '', line: '', overlay: '', ...cells };
    rows = [...rows.slice(0, at + 1), row, ...rows.slice(at + 1)];
    return id;
  };
  const rewrite = (text: string, instruction: string, fallback: string): string => {
    const { speaker } = splitSpeaker(text);
    const body = instruction.trim() ? `(rewritten) ${instruction.trim()}` : fallback;
    return speaker ? `${speaker}: ${body}` : body;
  };

  return {
    async getBrief(id: string, signal?: AbortSignal): Promise<Brief> {
      await wait(250, signal);
      guard();
      if (id !== SAMPLE_BRIEF_ID) throw new EngineError('not_found');
      return current();
    },

    async applyOp(_id: string, op: BriefOp, signal?: AbortSignal): Promise<Brief> {
      await wait(SAVE_MS, signal);
      guard();
      if (op.op === 'undo') {
        const prev = history.pop();
        if (!prev) throw new EngineError('bad_request', 'There is nothing to undo.');
        // Undo puts the rows back; a suggestion's state stays as it was (as the engine does).
        rows = prev;
        version += 1;
        return current();
      }
      snapshot();
      if (op.op === 'edit') {
        rowOf(op.rowId);
        edit(op.rowId, { [op.field]: op.value });
      } else if (op.op === 'insert') {
        insert(op.afterRowId, op.row);
      } else {
        rowOf(op.rowId);
        rows = rows.filter((r) => r.id !== op.rowId);
      }
      return current();
    },

    async regen(_id: string, req: RegenRequest, signal?: AbortSignal): Promise<RegenResult> {
      await wait(WRITE_MS, signal);
      guard();
      snapshot();
      if (req.target === 'insert') {
        const anchor = rowOf(req.afterRowId);
        const speaker = splitSpeaker(anchor.line).speaker ?? 'ROSE';
        const id = insert(req.afterRowId, {
          shot: `AI · close single of ${speaker} · SYNC`,
          line: `${speaker}: ${req.instruction.trim() || 'A new line that carries the scene on.'}`,
        });
        return { brief: current(), changed: [id] };
      }
      const row = rowOf(req.rowId);
      if (req.target === 'line') edit(row.id, { line: rewrite(row.line, req.instruction, `${splitSpeaker(row.line).text} (rewritten)`) });
      else if (req.target === 'visual') edit(row.id, { shot: req.instruction.trim() ? `${row.shot} · ${req.instruction.trim()}` : `${row.shot} (reframed)` });
      else if (req.target === 'overlay') edit(row.id, { overlay: req.instruction.trim().toUpperCase() || row.overlay });
      else edit(row.id, { line: rewrite(row.line, req.instruction, row.line) });
      return { brief: current(), changed: [row.id] };
    },

    async exportDocx(): Promise<{ blob: Blob; fileName: string }> {
      await wait(SAVE_MS);
      guard();
      throw new EngineError('failed', 'The sample has no Word document. Open a real brief to download one.');
    },

    async getReview(id: string, signal?: AbortSignal): Promise<Review> {
      await wait(250, signal);
      guard();
      if (id !== SAMPLE_REVIEW_ID) throw new EngineError('not_found');
      return { ...review, suggestions };
    },

    async reviewEvents(_id: string, onEvent: (e: ProgressEvent) => void): Promise<void> {
      onEvent({ type: 'done', id: null, at: null, ok: true, status: 'done', message: null });
    },

    async resolveSuggestion(_reviewId: string, sid: string, action: SuggestionAction, signal?: AbortSignal): Promise<SuggestionResult> {
      const note = action.action === 'accept' ? (action.instruction ?? '').trim() : '';
      await wait(note ? WRITE_MS : SAVE_MS, signal);
      guard();
      const sug = suggestions.find((s) => s.id === sid);
      if (!sug) throw new EngineError('not_found', 'No such suggestion.');
      if (action.action === 'dismiss' || action.action === 'reopen') {
        if (action.action === 'reopen' && sug.state === 'accepted') throw new EngineError('bad_request', 'That suggestion is applied. Undo the change to reopen it.');
        const next = { ...sug, state: action.action === 'dismiss' ? ('dismissed' as const) : ('open' as const) };
        suggestions = suggestions.map((s) => (s.id === sid ? next : s));
        return { brief: current(), suggestion: next, changed: [] };
      }
      snapshot();
      const field = suggestionField(sug);
      let changed: string[] = [];
      if (sug.kind === 'add-row') {
        const anchor = sug.afterRowId ?? '';
        const text = note ? `(written from your note) ${note}` : (sug.proposed ?? '');
        changed = [insert(anchor, { [field]: text, shot: field === 'shot' ? text : (sug.instruction ?? '') })];
      } else if (sug.kind === 'remove-row') {
        rows = rows.filter((r) => r.id !== sug.rowId);
      } else {
        const row = rowOf(sug.rowId ?? '');
        const cell = row[field];
        let value: string;
        if (note || sug.kind === 'instruction' || sug.proposed == null) {
          value = rewrite(cell, note || sug.instruction || '', cell);
        } else if (normaliseWords(cell) === normaliseWords(sug.current) || !cell.includes(sug.current)) {
          value = sug.proposed;
        } else {
          value = cell.replace(sug.current, sug.proposed);
        }
        edit(row.id, { [field]: value });
        changed = [row.id];
      }
      const next = { ...sug, state: 'accepted' as const };
      suggestions = suggestions.map((s) => (s.id === sid ? next : s));
      return { brief: current(), suggestion: next, changed };
    },
  };
}
