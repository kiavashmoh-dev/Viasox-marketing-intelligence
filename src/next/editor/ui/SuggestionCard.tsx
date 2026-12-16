/**
 * One review suggestion, attached under its row (or between two rows for a
 * row to add, or with the review's header for a place outside the table):
 * its rank in words, who said it before, the fault, the reason, the past
 * feedback it repeats, and the change itself (the current words and the
 * proposed words, with the difference marked; a new row shows its three
 * cells). Accept · Accept with my note · Dismiss. A card outside the table
 * (no row, no place the engine could find) offers Apply it · Apply with my
 * note · Dismiss: the engine works out the change there; when it finds
 * nothing to change, the card says what is hers to do and offers Mark as
 * done · Dismiss. Which buttons show is cardActions() (editorFormat), so no
 * open card is ever left with Dismiss alone. Accepted, dismissed and done
 * cards fold to one line and can be opened again to read; so does an open
 * one the supervisor does not recommend.
 *
 * The supervisor's word shows as one line (agrees, corrected with the
 * review's own words folded, or does not recommend with the reason). A
 * change the engine's check holds back, or refused when she accepted it,
 * lists the problems it would add and offers "Apply anyway".
 */

import { memo, useRef, useState } from 'react';
import type { BriefRow, ReviewSuggestion, RowCells } from '../../engine/engineTypes';
import type { SuggestionMode } from '../editorFormat';
import {
  FIELD_WORDS,
  KIND_WORDS,
  RANK_WORDS,
  STAMP_WORDS,
  canApplyAnyway,
  cardActions,
  foldedByDefault,
  labelKey,
  sourceWords,
  suggestionField,
  wordDiff,
  wouldAddProblem,
} from '../editorFormat';
import type { SuggestionWork } from '../reviewStore';
import {
  acceptSet,
  acceptSuggestion,
  acceptWithNote,
  applyAnyway,
  applySuggestion,
  clearSuggestionError,
  dismissSuggestion,
  markDone,
  reopenSuggestion,
  writeSuggestion,
} from '../reviewStore';
import { draftKey, setDraft } from '../briefStore';
import type { SuggestionSet } from '../reviewView';
import { InstructionBox } from './ActionBox';
import { cardDomId } from './editorDom';
import { RANK_TONE } from './editorTones';
import { BTN_PRIMARY, BTN_QUIET, BTN_SECONDARY, FOCUS } from '../../ui/styles';


interface Props {
  reviewId: string;
  s: ReviewSuggestion;
  mode: SuggestionMode;
  /** The row it changes (for a row to add: the row it goes after). */
  row: BriefRow | null;
  work: SuggestionWork | null;
  /** Show the folded card opened. */
  expanded: boolean;
  onToggle: (sid: string) => void;
  /** Scrolls to its row. */
  onShowRow?: (rowId: string) => void;
  /** The set it belongs to, when the review sent it with others under one finding. */
  set?: SuggestionSet;
}

function Diff({ before, after }: { before: string; after: string }) {
  const parts = wordDiff(before, after);
  return (
    <div className="grid grid-cols-[4.5rem_1fr] gap-x-3 gap-y-1 text-[13px] leading-snug">
      <span className="pt-px text-[11px] font-medium uppercase tracking-wide text-slate-400">Now</span>
      <p className="whitespace-pre-wrap text-slate-600">
        {before.trim() ? (
          parts.map((p, i) =>
            p.type === 'add' ? null : p.type === 'del' ? (
              <del key={i} className="rounded-sm bg-[#fbe4dc] text-[#9a3f26] decoration-[#c66939]/60">
                {p.text}
              </del>
            ) : (
              <span key={i}>{p.text}</span>
            ),
          )
        ) : (
          <span className="text-slate-400">Empty</span>
        )}
      </p>
      <span className="pt-px text-[11px] font-medium uppercase tracking-wide text-slate-400">Proposed</span>
      <p className="whitespace-pre-wrap text-slate-800">
        {after.trim() ? (
          parts.map((p, i) =>
            p.type === 'del' ? null : p.type === 'add' ? (
              <ins key={i} className="rounded-sm bg-[#e4efdf] text-[#2f4f28] no-underline">
                {p.text}
              </ins>
            ) : (
              <span key={i}>{p.text}</span>
            ),
          )
        ) : (
          <span className="text-slate-400">Silent (no words)</span>
        )}
      </p>
    </div>
  );
}

/** A new row's three cells, side by side. */
function NewRowCells({ cells, tone = 'new' }: { cells: RowCells; tone?: 'new' | 'old' }) {
  return (
    <div
      className={`mt-1 grid grid-cols-3 gap-3 rounded-lg border border-dashed px-3 py-2 ${
        tone === 'new' ? 'border-[#cddcc6] bg-[#f3f8f1]' : 'border-cream-border bg-cream/60'
      }`}
    >
      {(['shot', 'line', 'overlay'] as const).map((k) => (
        <div key={k}>
          <p className="text-[10px] uppercase tracking-wide text-slate-400">{FIELD_WORDS[k]}</p>
          <p className={`whitespace-pre-wrap ${tone === 'new' ? 'text-slate-800' : 'text-slate-600'}`}>
            {cells[k] || <span className="text-slate-300">{k === 'shot' ? 'No picture yet' : 'None'}</span>}
          </p>
        </div>
      ))}
    </div>
  );
}

/** The cells an add-row proposes: its whole row when it carries one, else the one cell its words fill. */
function proposedCells(s: ReviewSuggestion): RowCells {
  if (s.cells) return { shot: s.cells.shot ?? '', line: s.cells.line ?? '', overlay: s.cells.overlay ?? '' };
  const cells: RowCells = { shot: '', line: '', overlay: '' };
  const field = suggestionField(s);
  if (field !== 'label') cells[field] = s.proposed ?? '';
  return cells;
}

function TheChange({ s, row }: { s: ReviewSuggestion; row: BriefRow | null }) {
  const field = suggestionField(s);
  if (s.kind === 'add-row') {
    return (
      <div className="text-[13px] leading-snug">
        <p className="text-[11px] font-medium uppercase tracking-wide text-slate-400">
          New row after {row ? labelKey(row.label) : (s.afterRow ?? 'its row')}
        </p>
        <NewRowCells cells={proposedCells(s)} />
        {s.instruction && (
          <p className="mt-1.5 text-slate-600">
            <span className="text-slate-400">And: </span>
            {s.instruction}
          </p>
        )}
      </div>
    );
  }
  if (s.kind === 'remove-row') {
    const text = s.current || (row ? row[field] : '');
    return (
      <div className="text-[13px] leading-snug">
        <p className="text-[11px] font-medium uppercase tracking-wide text-slate-400">Remove {row ? labelKey(row.label) : (s.row ?? 'the row')}</p>
        {text && <p className="mt-0.5 whitespace-pre-wrap text-[#9a3f26] line-through decoration-[#c66939]/60">{text}</p>}
      </div>
    );
  }
  if (s.kind === 'change-place' && s.proposed != null) {
    return (
      <div>
        {s.row && <p className="mb-1 text-[11px] font-medium uppercase tracking-wide text-slate-400">In {s.row}</p>}
        <Diff before={s.current} after={s.proposed} />
      </div>
    );
  }
  if (s.kind === 'instruction' || s.proposed == null) {
    return (
      <div className="text-[13px] leading-snug">
        {s.current && (
          <p className="whitespace-pre-wrap text-slate-600">
            <span className="text-[11px] font-medium uppercase tracking-wide text-slate-400">Now </span>
            {s.current}
          </p>
        )}
        {s.instruction && (
          <p className="mt-1 whitespace-pre-wrap text-slate-800">
            <span className="text-[11px] font-medium uppercase tracking-wide text-slate-400">What to change </span>
            {s.instruction}
          </p>
        )}
      </div>
    );
  }
  return <Diff before={s.current} after={s.proposed} />;
}

/** The supervisor's one line on a review's suggestion; a corrected one keeps the review's own words folded. */
function SupervisorLine({ s }: { s: ReviewSuggestion }) {
  const note = s.supervisor;
  if (!note) return null;
  const reason = note.reason?.trim();
  const hadWords = s.reviewProposed != null || s.reviewCells != null;
  return (
    <div className="mt-1.5 text-xs leading-snug text-slate-500">
      <p>
        <span className="font-medium text-slate-600">{STAMP_WORDS[note.stamp] ?? 'The supervisor checked it'}</span>
        {reason && <span>. {reason}</span>}
      </p>
      {note.stamp === 'corrected' && hadWords && (
        <details className="group mt-1">
          <summary className={`inline-flex cursor-pointer list-none items-center gap-1.5 rounded ${FOCUS}`}>
            <span className="text-[9px] text-slate-400 transition-transform group-open:rotate-90" aria-hidden="true">
              ▶
            </span>
            The review&rsquo;s own words
          </summary>
          <div className="mt-1 pl-3.5 text-[13px] text-slate-600">
            {s.reviewCells ? (
              <NewRowCells cells={{ shot: s.reviewCells.shot ?? '', line: s.reviewCells.line ?? '', overlay: s.reviewCells.overlay ?? '' }} tone="old" />
            ) : (
              <p className="whitespace-pre-wrap">{s.reviewProposed?.trim() ? s.reviewProposed : 'Silent (no words)'}</p>
            )}
          </div>
        </details>
      )}
    </div>
  );
}

/** What the change would add to the brief, and "Apply anyway". */
function Problems({ items, onApply, disabled }: { items: readonly string[]; onApply?: () => void; disabled?: boolean }) {
  return (
    <div className="mt-2 rounded-lg border border-[#eadcae] bg-[#fbf5e3] px-3 py-2 text-xs text-[#7a5d0c]" role="alert">
      <p className="font-medium">This would add a problem to the brief:</p>
      {items.length > 0 && (
        <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[12.5px] leading-snug">
          {items.map((t, i) => (
            <li key={i}>{t}</li>
          ))}
        </ul>
      )}
      {onApply && (
        <button type="button" disabled={disabled} onClick={onApply} className={`${BTN_SECONDARY} mt-2`}>
          Apply anyway
        </button>
      )}
    </div>
  );
}

function WorthALook({ items }: { items: readonly string[] }) {
  return (
    <div className="mt-2 text-xs text-slate-500">
      <p className="font-medium text-slate-600">Worth a look if you accept it:</p>
      <ul className="mt-0.5 list-disc space-y-0.5 pl-4 leading-snug">
        {items.map((t, i) => (
          <li key={i}>{t}</li>
        ))}
      </ul>
    </div>
  );
}

function workWords(w: SuggestionWork): string {
  if (w.phase === 'waiting') return 'Waiting for the change before it';
  if (w.action === 'dismiss') return 'Dismissing';
  if (w.action === 'accept') return 'Applying';
  if (w.action === 'apply') return 'The engine is making the change';
  if (w.action === 'done') return 'Marking it as done';
  if (w.action === 'set') return 'Applying the set';
  return 'The engine is writing it';
}

/** What "Accept the set" will do, in one sentence. */
function setTitle(ready: number, engine: number, open: number): string {
  const outside = `${engine} outside the table, one after another by the engine`;
  const what = ready && engine ? `${ready} as written, together, then ${outside}` : ready ? `${ready} as written, together` : outside;
  const rest = open - ready - engine;
  return `Applies ${ready + engine}: ${what}.${rest > 0 ? ` The other ${rest} stay open.` : ''}`;
}

function SuggestionCard({ reviewId, s, mode, row, work, expanded, onToggle, onShowRow, set }: Props) {
  const [noting, setNoting] = useState(false);
  const noteButton = useRef<HTMLButtonElement | null>(null);
  const closeNote = () => {
    setNoting(false);
    requestAnimationFrame(() => noteButton.current?.focus());
  };
  const tone = RANK_TONE[s.rank] ?? RANK_TONE[3];
  const done = s.state !== 'open';
  const noteKey = draftKey(reviewId, 'note', s.id);
  const busy = work !== null && work.phase !== 'error';
  const where = s.kind === 'add-row' ? s.afterRowId : s.kind === 'change-place' ? null : s.rowId;
  // "Accept the set" sits on the set's first open card, when it would carry out at least two: the ones that go in
  // as written, then the ones outside the table the engine applies one by one.
  const setCount = set ? set.acceptable + set.engine : 0;
  const showSetButton = Boolean(set && set.firstShownId === s.id && setCount >= 2 && !done && !s.nothingToChange);
  const notRecommended = foldedByDefault(s);
  // The engine refused it when she accepted: the list it sent. Else the check's own warnings, held back before she tried.
  const refused = work?.phase === 'error' && work.problems ? work.problems.map((p) => p.text) : null;
  const flagged = !done && !refused && wouldAddProblem(s) ? (s.check?.warnings ?? []) : null;
  // Things the check found that do not hold it back (to look at, or found only with other suggestions together).
  const lookAt = !done && !refused && !flagged && s.check?.ok === true && (s.check.warnings?.length ?? 0) > 0 ? s.check.warnings : null;
  const rowsHere = new Map(row ? [[row.id, row] as const] : []);
  const anyway = refused !== null || canApplyAnyway(s, rowsHere);
  const actions = cardActions(s, mode, { refused: refused !== null, anyway });
  const outside = mode === 'outside';

  if ((done || notRecommended) && !expanded) {
    return (
      <div id={cardDomId(s.id)} className="flex items-center gap-2 py-1 text-xs text-slate-500">
        <span className={`h-1.5 w-1.5 rounded-full ${s.state === 'accepted' || s.state === 'done' ? 'bg-warm-sage' : 'bg-slate-300'}`} aria-hidden="true" />
        <span className="font-medium">
          {done ? (s.state === 'accepted' ? 'Accepted' : s.state === 'done' ? 'Done' : 'Dismissed') : 'Not recommended by the supervisor'}
        </span>
        <span className="text-slate-400">·</span>
        <span>{RANK_WORDS[s.rank]}</span>
        <span className="min-w-0 truncate text-slate-400">{s.title ?? KIND_WORDS[s.kind]}</span>
        <button type="button" onClick={() => onToggle(s.id)} className={`${BTN_QUIET} ml-auto shrink-0`}>
          Open
        </button>
      </div>
    );
  }

  return (
    <article
      id={cardDomId(s.id)}
      aria-label={`Suggestion: ${s.title ?? KIND_WORDS[s.kind]}`}
      className={`rounded-xl border border-cream-border border-l-[3px] ${tone.border} bg-white px-4 py-3 shadow-[0_1px_2px_rgba(30,58,95,0.04)] ${done ? 'opacity-80' : ''}`}
    >
      <header className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
        <span className={`rounded-full border px-2 py-0.5 font-medium ${tone.pill}`}>{RANK_WORDS[s.rank]}</span>
        <span className="text-slate-500">{sourceWords(s.source)}</span>
        <span className="text-slate-300">·</span>
        <span className="text-slate-500">{KIND_WORDS[s.kind]}</span>
        {where && onShowRow && (
          <button type="button" onClick={() => onShowRow(where)} className={`${BTN_QUIET} ml-auto`}>
            {row ? labelKey(row.label) : 'Show row'}
          </button>
        )}
        {(done || notRecommended) && (
          <button type="button" onClick={() => onToggle(s.id)} className={`${BTN_QUIET} ${where && onShowRow ? '' : 'ml-auto'}`}>
            Fold
          </button>
        )}
      </header>
      {s.title && <h4 className="mt-1.5 text-sm font-medium leading-snug text-navy">{s.title}</h4>}
      <SupervisorLine s={s} />
      {set && (
        <p className="mt-1 text-xs text-slate-500">
          Part of a set of {set.members.length}: {set.names.join(', ')}
        </p>
      )}
      {s.why && <p className="mt-1 text-[13px] leading-snug text-slate-600">{s.why}</p>}
      {s.rule?.trim() && <p className="mt-1 text-xs leading-snug text-slate-500">The rule it rests on: {s.rule}</p>}
      {s.feedback && (s.feedback.quote || s.feedback.ledger) && (
        <figure className="mt-2 border-l-2 border-warm-amber/50 pl-3 text-[13px] leading-snug">
          {s.feedback.quote ? (
            <>
              <blockquote className="font-display italic text-slate-700">&ldquo;{s.feedback.quote}&rdquo;</blockquote>
              <figcaption className="mt-0.5 text-[11px] text-slate-500">
                {[s.feedback.who && `The ${s.feedback.who}`, s.feedback.date].filter(Boolean).join(', ')}
                {s.feedback.ledger && ` · past feedback: ${s.feedback.ledger}${s.feedback.item ? `, item ${s.feedback.item}` : ''}`}
              </figcaption>
            </>
          ) : (
            <p className="text-[11px] text-slate-500">
              Repeats past feedback: {s.feedback.ledger}
              {s.feedback.item ? `, item ${s.feedback.item}` : ''}
            </p>
          )}
        </figure>
      )}

      <div className="mt-2.5">
        <TheChange s={s} row={row} />
      </div>

      {s.herWords && !done && (
        <p className="mt-2 text-xs text-slate-600">These are your own words: you typed them in this brief. Nothing changes them unless you accept.</p>
      )}
      {flagged && <Problems items={flagged} onApply={actions.includes('apply-anyway') ? () => void applyAnyway(reviewId, s) : undefined} disabled={busy} />}
      {lookAt && <WorthALook items={lookAt} />}
      {mode === 'advice' && !done && !flagged && (
        <p className="mt-2 text-xs text-slate-500">
          {s.applicable === false && s.reason?.trim()
            ? `${s.reason.trim()} Accept it with your note, or dismiss it.`
            : 'The words this suggestion changes are no longer in the row, so it shows as advice. Accept it with your note, or dismiss it.'}
        </p>
      )}
      {outside && !done && !s.nothingToChange && (
        <p className="mt-2 text-xs text-slate-500">
          This is about {s.row ? `“${s.row}”` : 'a part of the brief'}, outside the script table. Apply it and the engine makes the change there.
        </p>
      )}
      {s.nothingToChange && !done && (
        <p className="mt-2 text-[13px] leading-snug text-slate-700" role="status">
          {s.todo?.trim() ? (
            <>
              <span className="text-xs text-slate-500">Nothing in the brief to change. Yours to do: </span>
              {s.todo}
            </>
          ) : (
            <span className="text-xs text-slate-500">
              The engine found nothing in the brief to change for this one. Apply it with your note, mark it as done, or dismiss it.
            </span>
          )}
        </p>
      )}

      {done ? (
        <div className="mt-2 text-xs text-slate-500">
          {s.state === 'accepted' && s.todo?.trim() && (
            <p className="mb-1 text-[13px] leading-snug text-slate-700">
              <span className="text-xs text-slate-500">Applied. Still yours to do: </span>
              {s.todo}
            </p>
          )}
          <p className="flex flex-wrap items-center gap-3">
            {s.state === 'accepted' ? 'Accepted. Undo takes it back.' : s.state === 'done' ? 'Marked as done. Nothing changed in the brief.' : 'Dismissed.'}
            {actions.includes('reopen') && (
              <button type="button" disabled={busy} onClick={() => void reopenSuggestion(reviewId, s)} className={`${BTN_QUIET} ${FOCUS}`}>
                Bring it back
              </button>
            )}
            {work?.phase === 'error' && work.action === 'reopen' && (
              <span className="text-[#9a3f26]" role="alert">
                Not brought back. {work.message}
              </span>
            )}
          </p>
        </div>
      ) : busy ? (
        <p className="mt-2.5 inline-flex items-center gap-1.5 text-xs text-slate-500" role="status">
          <span
            className={`h-1.5 w-1.5 rounded-full ${work?.phase === 'working' ? 'bg-warm-amber animate-pulse motion-reduce:animate-none' : 'bg-slate-300'}`}
            aria-hidden="true"
          />
          {work && workWords(work)}…
        </p>
      ) : noting ? (
        <div className="mt-2.5">
          <InstructionBox
            question="Your note for the engine"
            draftKey={noteKey}
            sendLabel={actions.includes('apply-note') ? 'Apply with my note' : 'Rewrite with my note'}
            placeholder="For example: keep it shorter, and keep her name in it."
            error={work?.phase === 'error' ? work.message : null}
            onSend={(note) => {
              setNoting(false);
              setDraft(noteKey, null);
              void acceptWithNote(reviewId, s, note).then((r) => {
                // A refused rewrite shows its list on the card (with "Apply anyway"); any other failure reopens the box.
                // Either way her note is kept, so "Accept with my note" opens again with her words.
                if (!r.ok) {
                  setDraft(noteKey, note);
                  if (!r.problems) setNoting(true);
                }
              });
            }}
            onClose={() => {
              closeNote();
              clearSuggestionError(reviewId, s.id);
            }}
          />
        </div>
      ) : (
        <div className="mt-2.5 flex flex-wrap items-center gap-3">
          {showSetButton && set && (
            <button
              type="button"
              onClick={() => void acceptSet(reviewId, s)}
              title={setTitle(set.acceptable, set.engine, set.open)}
              className={`${BTN_PRIMARY} !px-3 !py-1.5 !text-xs`}
            >
              Accept the set ({setCount})
            </button>
          )}
          {actions.includes('accept') && (
            <button
              type="button"
              onClick={() => void acceptSuggestion(reviewId, s)}
              className={showSetButton ? BTN_SECONDARY : `${BTN_PRIMARY} !px-3 !py-1.5 !text-xs`}
            >
              {showSetButton ? 'Accept this one' : 'Accept'}
            </button>
          )}
          {actions.includes('write') && (
            <button type="button" onClick={() => void writeSuggestion(reviewId, s)} className={`${BTN_PRIMARY} !px-3 !py-1.5 !text-xs`}>
              Write it
            </button>
          )}
          {actions.includes('apply') && (
            <button
              type="button"
              onClick={() => void applySuggestion(reviewId, s)}
              className={showSetButton ? BTN_SECONDARY : `${BTN_PRIMARY} !px-3 !py-1.5 !text-xs`}
            >
              {showSetButton ? 'Apply this one' : 'Apply it'}
            </button>
          )}
          {actions.includes('mark-done') && (
            <button type="button" onClick={() => void markDone(reviewId, s)} className={`${BTN_PRIMARY} !px-3 !py-1.5 !text-xs`}>
              Mark as done
            </button>
          )}
          {(actions.includes('note') || actions.includes('apply-note')) && (
            <button ref={noteButton} type="button" onClick={() => setNoting(true)} className={BTN_SECONDARY}>
              {actions.includes('apply-note') ? 'Apply with my note' : 'Accept with my note'}
            </button>
          )}
          {actions.includes('dismiss') && (
            <button type="button" onClick={() => void dismissSuggestion(reviewId, s)} className={`${BTN_QUIET} ${FOCUS}`}>
              Dismiss
            </button>
          )}
          {work?.phase === 'error' && !refused && (
            <span className="text-xs text-[#9a3f26]" role="alert">
              {work.action === 'dismiss' ? 'Not dismissed.' : work.action === 'done' ? 'Not marked as done.' : 'Not applied.'} {work.message}
            </span>
          )}
        </div>
      )}
      {refused && !done && !busy && !noting && (
        <Problems items={refused} onApply={() => void applyAnyway(reviewId, s)} />
      )}
    </article>
  );
}

export default memo(SuggestionCard);
