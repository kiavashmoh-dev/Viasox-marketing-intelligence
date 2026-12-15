/**
 * One review suggestion, attached under its row (or between two rows for a
 * row to add): its rank in words, who said it before, the fault, the reason,
 * the past feedback it repeats, and the change itself (the current words and
 * the proposed words, with the difference marked). Accept · Accept with my
 * note · Dismiss. Accepted and dismissed cards fold to one line and can be
 * opened again to read.
 */

import { memo, useRef, useState } from 'react';
import type { BriefRow, ReviewSuggestion } from '../../engine/engineTypes';
import type { SuggestionMode } from '../editorFormat';
import { FIELD_WORDS, KIND_WORDS, RANK_WORDS, labelKey, sourceWords, suggestionField, wordDiff } from '../editorFormat';
import type { SuggestionWork } from '../reviewStore';
import { acceptSet, acceptSuggestion, acceptWithNote, clearSuggestionError, dismissSuggestion, reopenSuggestion, writeSuggestion } from '../reviewStore';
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

function TheChange({ s, row }: { s: ReviewSuggestion; row: BriefRow | null }) {
  const field = suggestionField(s);
  if (s.kind === 'add-row') {
    const cells: Record<'shot' | 'line' | 'overlay', string> = { shot: '', line: '', overlay: '' };
    if (field !== 'label') cells[field] = s.proposed ?? '';
    return (
      <div className="text-[13px] leading-snug">
        <p className="text-[11px] font-medium uppercase tracking-wide text-slate-400">
          New row after {row ? labelKey(row.label) : (s.afterRow ?? 'its row')}
        </p>
        <div className="mt-1 grid grid-cols-3 gap-3 rounded-lg border border-dashed border-[#cddcc6] bg-[#f3f8f1] px-3 py-2">
          {(['shot', 'line', 'overlay'] as const).map((k) => (
            <div key={k}>
              <p className="text-[10px] uppercase tracking-wide text-slate-400">{FIELD_WORDS[k]}</p>
              <p className="whitespace-pre-wrap text-slate-800">{cells[k] || <span className="text-slate-300">To be written</span>}</p>
            </div>
          ))}
        </div>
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

function workWords(w: SuggestionWork): string {
  if (w.phase === 'waiting') return 'Waiting for the change before it';
  if (w.action === 'dismiss') return 'Dismissing';
  if (w.action === 'accept') return 'Applying';
  return 'The engine is writing it';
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
  const where = s.kind === 'add-row' ? s.afterRowId : s.rowId;
  // "Accept the set" sits on the set's first open card, when at least two of it can be applied as written.
  const showSetButton = Boolean(set && set.firstShownId === s.id && set.acceptable >= 2);

  if (done && !expanded) {
    return (
      <div id={cardDomId(s.id)} className="flex items-center gap-2 py-1 text-xs text-slate-500">
        <span className={`h-1.5 w-1.5 rounded-full ${s.state === 'accepted' ? 'bg-warm-sage' : 'bg-slate-300'}`} aria-hidden="true" />
        <span className="font-medium">{s.state === 'accepted' ? 'Accepted' : 'Dismissed'}</span>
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
        {done && (
          <button type="button" onClick={() => onToggle(s.id)} className={`${BTN_QUIET} ${where && onShowRow ? '' : 'ml-auto'}`}>
            Fold
          </button>
        )}
      </header>
      {s.title && <h4 className="mt-1.5 text-sm font-medium leading-snug text-navy">{s.title}</h4>}
      {set && (
        <p className="mt-1 text-xs text-slate-500">
          Part of a set of {set.members.length}: {set.names.join(', ')}
        </p>
      )}
      {s.why && <p className="mt-1 text-[13px] leading-snug text-slate-600">{s.why}</p>}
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

      {mode === 'advice' && !done && (
        <p className="mt-2 text-xs text-slate-500">
          The words this suggestion changes are no longer in the row, so it shows as advice. Accept it with your note, or dismiss it.
        </p>
      )}
      {mode === 'outside' && !done && (
        <p className="mt-2 text-xs text-slate-500">
          This is about {s.row ? `“${s.row}”` : 'a part of the brief'} outside the script table, so it cannot be applied here. Change it in the Word document, then dismiss it.
        </p>
      )}

      {done ? (
        <p className="mt-2 flex flex-wrap items-center gap-3 text-xs text-slate-500">
          {s.state === 'accepted' ? 'Accepted. Undo takes it back.' : 'Dismissed.'}
          {s.state === 'dismissed' && (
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
            sendLabel="Rewrite with my note"
            placeholder="For example: keep it shorter, and keep her name in it."
            error={work?.phase === 'error' ? work.message : null}
            onSend={(note) => {
              setNoting(false);
              setDraft(noteKey, null);
              void acceptWithNote(reviewId, s, note).then((r) => {
                if (!r.ok) {
                  setDraft(noteKey, note);
                  setNoting(true);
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
              title={
                set.acceptable < set.open
                  ? `Accepts the ${set.acceptable} that can be applied as written. The other ${set.open - set.acceptable} stay open.`
                  : `Accepts all ${set.acceptable} together.`
              }
              className={`${BTN_PRIMARY} !px-3 !py-1.5 !text-xs`}
            >
              Accept the set
            </button>
          )}
          {mode === 'accept' && (
            <button
              type="button"
              onClick={() => void acceptSuggestion(reviewId, s)}
              className={showSetButton ? BTN_SECONDARY : `${BTN_PRIMARY} !px-3 !py-1.5 !text-xs`}
            >
              {showSetButton ? 'Accept this one' : 'Accept'}
            </button>
          )}
          {mode === 'write' && (
            <button type="button" onClick={() => void writeSuggestion(reviewId, s)} className={`${BTN_PRIMARY} !px-3 !py-1.5 !text-xs`}>
              Write it
            </button>
          )}
          {mode !== 'outside' && (
            <button ref={noteButton} type="button" onClick={() => setNoting(true)} className={BTN_SECONDARY}>
              Accept with my note
            </button>
          )}
          <button type="button" onClick={() => void dismissSuggestion(reviewId, s)} className={`${BTN_QUIET} ${FOCUS}`}>
            Dismiss
          </button>
          {work?.phase === 'error' && (
            <span className="text-xs text-[#9a3f26]" role="alert">
              {work.action === 'dismiss' ? 'Not dismissed.' : 'Not applied.'} {work.message}
            </span>
          )}
        </div>
      )}
    </article>
  );
}

export default memo(SuggestionCard);
