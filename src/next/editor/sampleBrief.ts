/**
 * Dev only: a built-in sample brief (a short invented drama, 15 rows), a
 * sample review (one suggestion of each kind and state: a whole added row,
 * a change to a place outside the table, a set of two, one the engine's
 * check holds back, one the engine refuses when accepted, the supervisor's
 * three stamps, her own words, one of the supervisor's own, and three cards
 * outside the table the engine carries out: a new cast entry, words in a set,
 * and one it finds nothing to change for), and the
 * supervisor's record of the brief's delivery (opened from the editor's top
 * bar), answered by a stand-in client that changes the sample in memory the
 * way the engine would. The dev page uses it with ?sample=1 so the editor
 * can be looked at with no engine running. Everything in it is invented; no
 * real names.
 *
 * The stand-in derives the written script from the rows exactly as the
 * engine does (every spoken beat, in order), renumbers beats within their
 * scene, keeps an undo history, and refuses an accept that would add a
 * problem (409 would_regress) unless it is sent with override.
 */

import { EngineError } from '../engine/engineErrors';
import type {
  Brief,
  BriefOp,
  BriefRow,
  ProgressEvent,
  RegenRequest,
  RegenResult,
  RegressProblem,
  Review,
  ReviewSuggestion,
  SetAction,
  SetResult,
  SuggestionAction,
  SuggestionResult,
} from '../engine/engineTypes';
import type { EditorClient } from './editorClient';
import { normaliseWords, splitSpeaker, suggestionField, suggestionMode } from './editorFormat';
import { setApplyOrder } from './reviewView';

export const SAMPLE_BRIEF_ID = 'sample-brief';
export const SAMPLE_REVIEW_ID = 'sample-review';
/** The supervisor's record of the sample brief's delivery. */
export const SAMPLE_SUPERVISION_ID = 'sample-supervision';

/** The sample brief's words outside the table, by place id (what PLACES.json lists). */
const SAMPLE_PLACES: Record<string, { name: string; text: string }> = {
  editor_note: { name: 'Editor note', text: 'Keep every close-up of the ankles soft and warm, with no clinical light.' },
  'bullets[0]': { name: 'Before you export', text: 'Export two versions: 9:16 and 4:5.' },
  socks: { name: 'Socks', text: 'Viasox EasyStretch crew, one pattern (to confirm), worn by ROSE from S02 · 02.' },
  'cast[0]': { name: 'Cast · ROSE', text: 'ROSE: 74, a retired seamstress, soft grey curls.' },
  'cast[1]': { name: 'Cast · LENA', text: 'LENA: 45, her daughter, quick and warm.' },
  'sets[0]': { name: 'Sets · KITCHEN', text: 'KITCHEN: a small kitchen, a window over the sink, a table set for two.' },
};

/** "Apply it" on these finds nothing in the brief to change: the sentence the stand-in leaves on the card. */
const NOTHING_TO_CHANGE: Record<string, string> = {
  s12: 'Choose the pattern from the library yourself; the brief can name it once you have.',
};

/** Accepting these as written adds a problem: the stand-in refuses them unless sent with override. */
const REFUSED: Record<string, RegressProblem[]> = {
  s9: [{ text: 'S02 · 04 and the export notes now name the outing differently.', level: 'judge', rowId: 'r14' }],
};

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
      supervisor: { stamp: 'endorsed', reason: 'The ache is the cost the whole scene is about' },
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
      proposed: 'the top resting flat, the skin beneath unmarked when it is rolled back down',
      reviewProposed: 'the top resting flat with no band, the skin beneath unmarked when it is rolled back down',
      why: 'The next line says she cannot feel the top. The picture should prove it.',
      supervisor: { stamp: 'corrected', reason: 'The caption already names the band; the picture only needs to show it' },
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
      supervisor: { stamp: 'not-recommended', reason: 'The caption would be read twice: S02 · 01 already says it aloud' },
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
      cells: {
        shot: 'AI · KITCHEN · close single of LENA, her mind made up · SYNC',
        line: 'LENA: Then I am finding you a pair that lets you stay.',
        overlay: '',
      },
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
      herWords: true,
      state: 'open',
    },
    {
      id: 's7',
      group: 'f7',
      rank: 3,
      source: 'new',
      kind: 'change-place',
      rowId: null,
      placeId: 'editor_note',
      row: 'Editor note',
      title: 'The editor note says what to avoid, not what to do',
      current: 'with no clinical light',
      proposed: 'in soft window light',
      why: 'An editor acts on what to show.',
      state: 'open',
    },
    {
      id: 's10',
      group: 'f7',
      rank: 3,
      source: 'supervisor',
      kind: 'change-place',
      rowId: null,
      placeId: 'bullets[0]',
      row: 'Before you export',
      title: 'The export notes leave out the square version',
      current: 'two versions: 9:16 and 4:5',
      proposed: 'three versions: 9:16, 4:5 and 1:1',
      why: 'The cover lists three formats.',
      rule: 'Every place that states a count says the same count.',
      state: 'open',
    },
    {
      id: 's8',
      group: 'f8',
      rank: 2,
      source: 'reviewer',
      kind: 'change-line',
      rowId: 'r15',
      row: 'S02 · 05',
      field: 'line',
      title: 'The last line could say where she is going',
      current: 'ROSE: The whole market.',
      proposed: 'ROSE: The whole market, and the bakery at the far end, and the long way home by the river.',
      why: 'The ending can name the outing she gets back.',
      check: { ok: false, warnings: ['S02 · 05: the line is longer than its picture holds.'] },
      state: 'open',
    },
    {
      id: 's9',
      group: 'f9',
      rank: 3,
      source: 'new',
      kind: 'change-line',
      rowId: 'r14',
      row: 'S02 · 04',
      field: 'line',
      title: 'Name the outing the way the export notes do',
      current: "LENA: Good. Then you're walking the whole market with me.",
      proposed: "LENA: Good. Then you're walking the whole Saturday market with me.",
      why: 'One name for the outing everywhere.',
      supervisor: { stamp: 'endorsed', reason: '' },
      state: 'open',
    },
    {
      id: 's11',
      group: 'f4',
      rank: 2,
      source: 'strategist',
      kind: 'instruction',
      rowId: null,
      row: 'Cast',
      title: 'The scene ends before the daughter decides to act',
      current: '',
      instruction: 'Add: MARGARET: 72, a friend from the market, a red scarf.',
      why: 'The new row names a friend the cast does not list yet.',
      applicable: false,
      reason: 'That place is not a line of the script table: advice only.',
      state: 'open',
    },
    {
      id: 's12',
      group: 's12',
      rank: 2,
      source: 'reviewer',
      kind: 'instruction',
      rowId: null,
      row: 'Socks',
      title: 'The pattern is still to confirm',
      current: 'one pattern (to confirm)',
      instruction: 'Name the pattern ROSE wears, one the library holds.',
      why: 'Every sock shot rests on the pattern.',
      applicable: false,
      reason: 'That place is not a line of the script table: advice only.',
      state: 'open',
    },
    {
      id: 's13',
      group: 's13',
      rank: 3,
      source: 'new',
      kind: 'instruction',
      rowId: null,
      row: 'Sets',
      title: 'The kitchen set is missing what the scene uses',
      current: 'a table set for two',
      instruction: "Change 'a table set for two' to 'a table set for two, two mugs on the counter'.",
      why: 'LENA carries two mugs in S01 · 02.',
      applicable: false,
      reason: 'That place is not a line of the script table: advice only.',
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
    by: 'review',
    check: { checked: true, newCount: 1, fixedCount: 3, rounds: 1 },
    supervisor: {
      verdict: 'Agrees with the review, with one correction',
      verdictWhy: 'The suggestions keep the story and fix its pain. One caption change would repeat a spoken line, so it is not recommended.',
      missed: [{ class: 'A product word stated before the product is shown', where: 'S02 · 01', stage: 'review' }],
      gates: [],
      notChecked: ['The product page itself: the supervisor has no web access.'],
    },
  };
}

/** The supervisor's record of the sample brief's delivery (review-shaped, by 'supervisor'). */
function sampleSupervision(): Review {
  return {
    id: SAMPLE_SUPERVISION_ID,
    briefId: SAMPLE_BRIEF_ID,
    depth: 'default',
    status: 'done',
    progress: ['Read the run', 'Checked the brief', 'Applied two changes'],
    error: null,
    by: 'supervisor',
    verdict: 'Delivered after two corrections',
    verdictWhy: 'The brief keeps the reference and the product facts hold. Two rows were mended before delivery.',
    suggestions: [
      {
        id: 'v1',
        group: 'v1',
        rank: 2,
        source: 'supervisor',
        kind: 'change-line',
        rowId: 'r8',
        row: 'S01 · 07',
        field: 'line',
        title: 'The question lands harder as a statement',
        current: 'LENA: Then why do you keep buying the same ones?',
        proposed: 'LENA: Then stop buying the same ones.',
        why: 'Left as a card: it changes her tone, so it is yours to rule.',
        rule: 'A change of tone is the strategist’s call.',
        state: 'open',
      },
    ],
    check: { checked: true, newCount: 0, fixedCount: 2, rounds: 0 },
    supervisor: {
      verdict: 'Delivered after two corrections',
      verdictWhy: 'The brief keeps the reference and the product facts hold. Two rows were mended before delivery.',
      missed: [{ class: 'A picture that did not match its line', where: 'S01 · 03', stage: 'after the fixes' }],
      gates: [
        { gate: 'A', present: true, obeyed: true, note: '' },
        { gate: 'B', present: true, obeyed: true, note: '' },
        { gate: 'C1', present: false, obeyed: false, note: 'The run went from the readers straight to its fixes.' },
        { gate: 'C2', present: true, obeyed: true, note: '' },
      ],
      notChecked: [],
    },
    changedBeforeDelivery: [
      {
        id: 'c1',
        title: 'The picture now shows what the line says',
        rule: 'Every picture shows what its line says.',
        kind: 'change-visual',
        row: 'S01 · 03',
        before: "AI · KITCHEN · close on ROSE's feet · SILENT",
        after: "AI · KITCHEN · close on ROSE's ankles, puffy above her shoes, a deep sock line pressed into the skin · SILENT",
      },
      {
        id: 'c2',
        title: 'The export notes match the cover',
        rule: 'Every place that states a count says the same count.',
        kind: 'change-place',
        row: 'Before you export',
        before: 'Export one version: 9:16.',
        after: 'Export two versions: 9:16 and 4:5.',
      },
    ],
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
    supervisionId: SAMPLE_SUPERVISION_ID,
  };
}

/** A stand-in for the engine, answering from the sample in memory. */
export function createSampleClient(): EditorClient {
  let nextId = SAMPLE_ROWS.length + 1;
  let rows: BriefRow[] = SAMPLE_ROWS.map((r, i) => ({ id: `r${i + 1}`, ...r }));
  let places: Record<string, { name: string; text: string }> = { ...SAMPLE_PLACES };
  // One entry per undo step; `accepted` names the suggestions that step applied.
  const history: { rows: BriefRow[]; places: typeof places; accepted: { reviewId: string; sid: string }[] }[] = [];
  let version = 0;
  const review = sampleReview();
  const supervision = sampleSupervision();
  // Each record's suggestions, by review id.
  const lists = new Map<string, ReviewSuggestion[]>([
    [SAMPLE_REVIEW_ID, review.suggestions ?? []],
    [SAMPLE_SUPERVISION_ID, supervision.suggestions ?? []],
  ]);
  const listOf = (reviewId: string): ReviewSuggestion[] => {
    const list = lists.get(reviewId);
    if (!list) throw new EngineError('not_found', 'No such review.');
    return list;
  };
  const putSuggestion = (reviewId: string, next: ReviewSuggestion) => {
    lists.set(reviewId, listOf(reviewId).map((s) => (s.id === next.id ? next : s)));
  };

  const current = () => build(rows, history.length > 0, version);
  const guard = () => {
    if (sampleControls.offline) throw new EngineError('offline');
  };
  const snapshot = () => {
    history.push({ rows, places, accepted: [] });
    version += 1;
  };
  /** What accepting it as written would add (the engine's guard); empty when nothing. */
  const problemsOf = (sug: ReviewSuggestion): RegressProblem[] => {
    if (REFUSED[sug.id]) return REFUSED[sug.id];
    if (sug.check?.ok === false) return sug.check.warnings.map((text) => ({ text, level: 'judge', rowId: sug.rowId ?? null }));
    return [];
  };
  const refuse = (problems: RegressProblem[]): never => {
    throw new EngineError('would_regress', undefined, 409, problems);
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
  /**
   * "Apply it" on a card outside the table, as the engine does: an instruction that starts "Add:" adds an entry
   * after the last entry of the list its row names; words found once in one place are replaced (by the words
   * after "to" in the instruction, or by her note); anything else finds nothing to change (409
   * nothing_to_change, the sentence kept on the card). Nothing changes when it fails.
   */
  const applyOutside = (reviewId: string, sug: ReviewSuggestion, note: string): void => {
    const head = (sug.row ?? '').split(/[,·]/)[0].trim().toLowerCase();
    const ask = sug.instruction ?? '';
    const list = Object.keys(places).filter((id) => /\[\d+\]$/.test(id) && places[id].name.toLowerCase().startsWith(head));
    if (!NOTHING_TO_CHANGE[sug.id] && /^add:/i.test(ask) && list.length > 0) {
      const text = note ? `(written from your note) ${note}` : ask.replace(/^add:\s*/i, '');
      const base = list[list.length - 1].replace(/\[\d+\]$/, '');
      const name = `${places[list[0]].name.split(' · ')[0]} · ${text.split(':')[0].trim()}`;
      places = { ...places, [`${base}[${list.length}]`]: { name, text } };
      return;
    }
    const holder = sug.current ? Object.keys(places).filter((id) => places[id].text.split(sug.current).length === 2) : [];
    if (!NOTHING_TO_CHANGE[sug.id] && holder.length === 1) {
      const to = /to '([^']+)'/.exec(ask)?.[1];
      const value = note ? `(written from your note) ${note}` : (to ?? `${sug.current} (written by the engine)`);
      places = { ...places, [holder[0]]: { ...places[holder[0]], text: places[holder[0]].text.replace(sug.current, value) } };
      return;
    }
    const todo = NOTHING_TO_CHANGE[sug.id] ?? 'Nothing in the brief can say this yet: check it yourself.';
    putSuggestion(reviewId, { ...sug, todo, nothingToChange: true });
    throw new EngineError('nothing_to_change', todo, 409);
  };

  /** Makes one suggestion's change (no undo step of its own); the rows it changed. */
  const applyOne = (sug: ReviewSuggestion, note: string): string[] => {
    const field = suggestionField(sug);
    if (sug.kind === 'change-place') {
      const place = sug.placeId ? places[sug.placeId] : undefined;
      if (!place) throw new EngineError('not_found', 'That place is not in the brief any more.');
      const at = place.text.indexOf(sug.current);
      if (!sug.current || at === -1 || place.text.indexOf(sug.current, at + 1) !== -1) {
        throw new EngineError('bad_request', 'Those words are not in that place once and only once any more.');
      }
      const value = note ? `(written from your note) ${note}` : (sug.proposed ?? sug.current);
      places = { ...places, [sug.placeId!]: { ...place, text: place.text.replace(sug.current, value) } };
      return [];
    }
    if (sug.kind === 'add-row') {
      const anchor = sug.afterRowId ?? '';
      if (sug.cells && !note) return [insert(anchor, { shot: sug.cells.shot, line: sug.cells.line, overlay: sug.cells.overlay })];
      const text = note ? `(written from your note) ${note}` : (sug.proposed ?? '');
      return [insert(anchor, { [field]: text, shot: sug.cells?.shot || (field === 'shot' ? text : (sug.instruction ?? '')) })];
    }
    if (sug.kind === 'remove-row') {
      rows = rows.filter((r) => r.id !== sug.rowId);
      return [];
    }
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
    return [row.id];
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
        // Undo puts the rows and the words outside the table back, and reopens the suggestions that step applied (as the engine does).
        rows = prev.rows;
        places = prev.places;
        for (const { reviewId, sid } of prev.accepted) {
          const sug = listOf(reviewId).find((x) => x.id === sid);
          if (sug) putSuggestion(reviewId, { ...sug, state: 'open' });
        }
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
      if (id === SAMPLE_REVIEW_ID) return { ...review, suggestions: listOf(id) };
      if (id === SAMPLE_SUPERVISION_ID) return { ...supervision, suggestions: listOf(id) };
      throw new EngineError('not_found');
    },

    async reviewEvents(_id: string, onEvent: (e: ProgressEvent) => void): Promise<void> {
      onEvent({ type: 'done', id: null, at: null, ok: true, status: 'done', message: null });
    },

    async resolveSuggestion(reviewId: string, sid: string, action: SuggestionAction, signal?: AbortSignal): Promise<SuggestionResult> {
      const note = action.action === 'accept' ? (action.instruction ?? '').trim() : '';
      await wait(note ? WRITE_MS : SAVE_MS, signal);
      guard();
      const sug = listOf(reviewId).find((s) => s.id === sid);
      if (!sug) throw new EngineError('not_found', 'No such suggestion.');
      if (action.action === 'dismiss' || action.action === 'reopen' || action.action === 'done') {
        if (action.action !== 'dismiss' && sug.state === 'accepted') throw new EngineError('bad_request', 'That suggestion is applied. Undo the change to reopen it.');
        const state = action.action === 'dismiss' ? ('dismissed' as const) : action.action === 'done' ? ('done' as const) : ('open' as const);
        const next = { ...sug, state };
        putSuggestion(reviewId, next);
        return { brief: current(), suggestion: next, changed: [] };
      }
      if (!action.override) {
        const problems = problemsOf(sug);
        if (problems.length) refuse(problems);
      }
      const before = { rows, places, version, depth: history.length };
      snapshot();
      let changed: string[];
      const outside = suggestionMode(sug, new Map(rows.map((r) => [r.id, r] as const))) === 'outside';
      try {
        if (outside) {
          applyOutside(reviewId, sug, note);
          changed = [];
        } else changed = applyOne(sug, note);
      } catch (err) {
        // Nothing moves when a change cannot be made.
        rows = before.rows;
        places = before.places;
        version = before.version;
        history.length = before.depth;
        throw err;
      }
      const next = { ...sug, state: 'accepted' as const };
      putSuggestion(reviewId, next);
      history[history.length - 1].accepted.push({ reviewId, sid: next.id });
      return { brief: current(), suggestion: next, changed };
    },

    async acceptSuggestionSet(reviewId: string, group: string, action: SetAction = { action: 'accept' }, signal?: AbortSignal): Promise<SetResult> {
      await wait(SAVE_MS, signal);
      guard();
      const map = new Map(rows.map((r) => [r.id, r] as const));
      const members = listOf(reviewId).filter(
        (s) => s.group === group && s.state === 'open' && suggestionMode(action.override ? { ...s, check: undefined } : s, map) === 'accept',
      );
      if (!members.length) throw new EngineError('bad_request', 'Nothing in this set can be applied as written.');
      if (!action.override) {
        const problems = members.flatMap(problemsOf);
        if (problems.length) refuse(problems);
      }
      // One undo step for the whole set, in the order that keeps rows in place.
      const before = { rows, places, version, depth: history.length };
      snapshot();
      const changed: string[] = [];
      const done: ReviewSuggestion[] = [];
      try {
        for (const sug of setApplyOrder(current(), members)) {
          changed.push(...applyOne(sug, ''));
          done.push({ ...sug, state: 'accepted' });
        }
      } catch (err) {
        rows = before.rows;
        places = before.places;
        version = before.version;
        history.length = before.depth;
        throw err;
      }
      for (const next of done) {
        putSuggestion(reviewId, next);
        history[history.length - 1].accepted.push({ reviewId, sid: next.id });
      }
      return { brief: current(), suggestions: done, changed };
    },
  };
}
