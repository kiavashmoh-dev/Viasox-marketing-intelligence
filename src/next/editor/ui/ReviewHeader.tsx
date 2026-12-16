/**
 * Review mode: the header above the script. The verdict and its reason, the
 * supervisor's verdict and the engine's check line, the counts, what the head
 * of marketing would say first, what the supervisor changed before delivery,
 * "Confirm before build" as a checklist to read, "For you to rule",
 * suggestions about places outside the table, and the filter with what is
 * left. The same header shows the supervisor's record of a delivered brief
 * (review.by 'supervisor').
 */

import { useState } from 'react';
import type { ReactNode } from 'react';
import type { Brief, DeliveryChange, Review, ReviewSuggestion } from '../../engine/engineTypes';
import { RANK_WORDS, checkWords, gateWords, plural, sourceWords } from '../editorFormat';
import type { RankFilter, ReviewPlacement, SuggestionFilter } from '../reviewView';
import { firstThings, setKey } from '../reviewView';
import type { SuggestionWork } from '../reviewStore';
import SuggestionCard from './SuggestionCard';
import { RANK_TONE } from './editorTones';
import { BTN_QUIET, CARD, FOCUS } from '../../ui/styles';

interface Props {
  review: Review;
  brief: Brief;
  placement: ReviewPlacement;
  filter: SuggestionFilter;
  onFilter: (f: SuggestionFilter) => void;
  work: Readonly<Record<string, SuggestionWork>>;
  expanded: ReadonlySet<string>;
  onToggle: (sid: string) => void;
  onShowRow: (rowId: string) => void;
  /** Rows named by label (in Confirm before build), mapped to ids when found. */
  rowIdByKey: ReadonlyMap<string, string>;
}

const FILTERS: { id: RankFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 1, label: RANK_WORDS[1] },
  { id: 2, label: RANK_WORDS[2] },
  { id: 3, label: RANK_WORDS[3] },
];

function Section({ title, count, open = false, children }: { title: string; count?: number; open?: boolean; children: ReactNode }) {
  return (
    <details open={open} className="group border-t border-cream-border/80 py-2.5 first:border-t-0">
      <summary className={`flex cursor-pointer list-none items-center gap-2 rounded text-sm font-medium text-navy ${FOCUS}`}>
        <span className="text-[10px] text-slate-400 transition-transform group-open:rotate-90" aria-hidden="true">
          ▶
        </span>
        {title}
        {typeof count === 'number' && <span className="text-xs font-normal text-slate-400">{count}</span>}
      </summary>
      <div className="mt-2 pl-4">{children}</div>
    </details>
  );
}

function VerdictWhy({ text }: { text: string }) {
  const [all, setAll] = useState(false);
  const long = text.length > 260;
  return (
    <div className="mt-1.5 max-w-3xl text-[13.5px] leading-relaxed text-slate-600">
      <p className={long && !all ? 'line-clamp-3' : ''}>{text}</p>
      {long && (
        <button type="button" onClick={() => setAll((a) => !a)} className={`${BTN_QUIET} mt-0.5`}>
          {all ? 'Less' : 'Read all of it'}
        </button>
      )}
    </div>
  );
}

function RowLinks({ labels, rowIdByKey, onShowRow }: { labels: string[]; rowIdByKey: ReadonlyMap<string, string>; onShowRow: (id: string) => void }) {
  if (!labels.length) return null;
  return (
    <span className="ml-1 inline-flex flex-wrap gap-1.5">
      {labels.map((l) => {
        const id = rowIdByKey.get(l.trim());
        return id ? (
          <button key={l} type="button" onClick={() => onShowRow(id)} className={`${BTN_QUIET} !text-navy`}>
            {l}
          </button>
        ) : (
          <span key={l} className="text-xs text-slate-500">
            {l}
          </span>
        );
      })}
    </span>
  );
}

function Change({ c }: { c: DeliveryChange }) {
  return (
    <li className="text-[13px] leading-snug">
      <p className="font-medium text-slate-800">
        {c.title || 'A change'}
        {c.row && <span className="font-normal text-slate-500"> · {c.row}</span>}
      </p>
      <div className="mt-1 grid grid-cols-[4.5rem_1fr] gap-x-3 gap-y-1">
        <span className="pt-px text-[11px] font-medium uppercase tracking-wide text-slate-400">Before</span>
        <p className="whitespace-pre-wrap text-slate-600">{c.before.trim() ? c.before : <span className="text-slate-400">Empty</span>}</p>
        <span className="pt-px text-[11px] font-medium uppercase tracking-wide text-slate-400">After</span>
        <p className="whitespace-pre-wrap text-slate-800">{c.after.trim() ? c.after : <span className="text-slate-400">Removed</span>}</p>
      </div>
      {c.rule?.trim() && <p className="mt-1 text-xs text-slate-500">The rule: {c.rule}</p>}
    </li>
  );
}

function First({ s, onShowRow }: { s: ReviewSuggestion; onShowRow: (id: string) => void }) {
  const where = s.kind === 'add-row' ? s.afterRowId : s.rowId;
  return (
    <li className="border-l-2 border-warm-terracotta/70 pl-3">
      <p className="text-sm font-medium leading-snug text-slate-800">{s.title ?? s.why}</p>
      {s.title && <p className="mt-0.5 text-[13px] leading-snug text-slate-600">{s.why}</p>}
      <p className="mt-1 flex flex-wrap items-center gap-x-3 text-xs text-slate-500">
        <span>{sourceWords(s.source)}</span>
        {where && (
          <button type="button" onClick={() => onShowRow(where)} className={BTN_QUIET}>
            Show it in the table
          </button>
        )}
      </p>
    </li>
  );
}

export default function ReviewHeader({ review, brief, placement, filter, onFilter, work, expanded, onToggle, onShowRow, rowIdByKey }: Props) {
  const suggestions = review.suggestions ?? [];
  const counts = review.counts ?? {};
  const first = firstThings(suggestions);
  const confirm = review.confirmBeforeBuild ?? [];
  const toRule = review.toRule ?? [];
  const kept = review.keptByRule ?? [];
  const holds = review.holdsUp ?? [];
  const rowsById = new Map(brief.rows.map((r) => [r.id, r]));
  const bySupervisor = review.by === 'supervisor';
  const sup = review.supervisor;
  const changed = review.changedBeforeDelivery ?? [];
  const missed = sup?.missed ?? [];
  const notChecked = sup?.notChecked ?? [];
  const gatesLine = sup?.gates?.length ? gateWords(sup.gates) : null;
  // The supervisor's verdict on a review shows beside the review's own; on its own record it is the verdict.
  const verdict = review.verdict || (bySupervisor ? sup?.verdict : '') || 'Reviewed';
  const verdictWhy = review.verdictWhy || (bySupervisor ? sup?.verdictWhy : '') || '';
  const supVerdict = !bySupervisor && sup?.verdict?.trim() ? sup : null;
  const origin = brief.origin;
  const uploaded = origin === 'docx' || (typeof origin === 'object' && origin !== null && origin.kind === 'upload');
  const placeCards = placement.outside.some(({ s }) => s.state === 'open');

  const countParts = [
    counts.rank1 ? `${counts.rank1} would send it back` : null,
    counts.rank2 ? `${counts.rank2} to fix` : null,
    counts.polish ? `${counts.polish} polish` : null,
    counts.toRule ? `${counts.toRule} for you to rule` : null,
  ].filter(Boolean);

  return (
    <section aria-label="The review" className={`${CARD} px-5 py-4`}>
      <p className="text-[11px] font-medium uppercase tracking-[0.12em] text-slate-400">{bySupervisor ? 'The supervisor\u2019s check' : 'Review'}</p>
      <h2 className="mt-0.5 font-display text-[24px] leading-tight text-navy">{verdict}</h2>
      {verdictWhy && <VerdictWhy text={verdictWhy} />}
      {supVerdict && (
        <div className="mt-2.5 border-l-2 border-cream-border pl-3">
          <p className="text-[11px] font-medium uppercase tracking-[0.12em] text-slate-400">The supervisor</p>
          <p className="mt-0.5 text-sm font-medium leading-snug text-navy">{supVerdict.verdict}</p>
          {supVerdict.verdictWhy && <VerdictWhy text={supVerdict.verdictWhy} />}
        </div>
      )}
      {review.check && <p className="mt-2 text-xs text-slate-600">{checkWords(review.check)}</p>}
      {gatesLine && (
        <p className="mt-1 text-xs text-[#9a3f26]">
          {gatesLine}
          {sup?.gates
            ?.filter((g) => (!g.present || !g.obeyed) && g.note?.trim())
            .map((g) => ` ${g.note.trim()}`)
            .join('')}
        </p>
      )}
      {sup && uploaded && (
        <p className="mt-1 text-xs text-slate-500">This brief came from a Word document, so the engine cannot tell your own words from the writer&rsquo;s.</p>
      )}
      <p className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-500">
        {countParts.length > 0 && <span>{countParts.join(' · ')}</span>}
        {review.labelled && (
          <span>
            Labelled {review.labelled}
            {review.reads ? `, reads ${review.reads}` : ''}
          </span>
        )}
      </p>

      <div className="mt-3">
        {first.length > 0 && (
          <Section title="What the head of marketing would say first" count={first.length} open>
            <ul className="space-y-2.5">
              {first.map((s) => (
                <First key={s.id} s={s} onShowRow={onShowRow} />
              ))}
            </ul>
          </Section>
        )}
        {changed.length > 0 && (
          <Section title="What the supervisor changed before delivery" count={changed.length}>
            <ul className="space-y-3">
              {changed.map((c, i) => (
                <Change key={c.id || i} c={c} />
              ))}
            </ul>
          </Section>
        )}
        {confirm.length > 0 && (
          <Section title="Confirm before build" count={confirm.length} open>
            <ul className="space-y-1.5">
              {confirm.map((c, i) => (
                <li key={i} className="flex gap-2.5 text-[13px] leading-snug text-slate-700">
                  <span className="mt-[3px] h-3 w-3 shrink-0 rounded-[3px] border border-slate-300 bg-white" aria-hidden="true" />
                  <span className="min-w-0">
                    {c.fact}
                    {c.check && <span className="text-slate-500"> {c.check}</span>}
                    <RowLinks labels={c.rows ?? []} rowIdByKey={rowIdByKey} onShowRow={onShowRow} />
                  </span>
                </li>
              ))}
            </ul>
          </Section>
        )}
        {toRule.length > 0 && (
          <Section title="For you to rule" count={toRule.length} open>
            <ul className="space-y-3">
              {toRule.map((t, i) => (
                <li key={i} className="text-[13px] leading-snug text-slate-700">
                  {t.place && <p className="font-medium text-slate-800">{t.place}</p>}
                  {t.readings && t.readings.length > 0 && (
                    <ol className="mt-1 space-y-1">
                      {t.readings.map((r, j) => (
                        <li key={j} className="grid grid-cols-[5.5rem_1fr] gap-2">
                          <span className="text-xs text-slate-500">Reading {j + 1}</span>
                          <span>
                            {r}
                            {t.fixes?.[j]?.trim() && <span className="block text-slate-500">Fix: {t.fixes[j]}</span>}
                          </span>
                        </li>
                      ))}
                    </ol>
                  )}
                  {t.default && <p className="mt-1 text-xs text-slate-500">If you do not rule: {t.default}</p>}
                </li>
              ))}
            </ul>
          </Section>
        )}
        {placement.outside.length > 0 && (
          <Section title="Outside the table" count={placement.outside.length} open={placeCards}>
            <p className="mb-2 text-xs text-slate-500">About parts of the brief the table does not hold (notes, cast, the export list), or rows that are gone.</p>
            <div className="space-y-2">
              {placement.outside.map(({ s, mode }) => (
                <SuggestionCard
                  key={s.id}
                  reviewId={review.id}
                  s={s}
                  mode={mode}
                  row={(s.rowId && rowsById.get(s.rowId)) || null}
                  work={work[s.id] ?? null}
                  expanded={expanded.has(s.id)}
                  onToggle={onToggle}
                  set={placement.sets.get(setKey(s))}
                />
              ))}
            </div>
          </Section>
        )}
        {missed.length > 0 && (
          <Section title={bySupervisor ? 'What the writing run missed' : 'What the review missed'} count={missed.length}>
            <ul className="space-y-1.5 text-[13px] leading-snug text-slate-700">
              {missed.map((m, i) => (
                <li key={i}>
                  {m.class}
                  {m.where && <span className="text-slate-500"> · {m.where}</span>}
                </li>
              ))}
            </ul>
          </Section>
        )}
        {notChecked.length > 0 && (
          <Section title="What the supervisor did not check" count={notChecked.length}>
            <ul className="space-y-1 text-[13px] leading-snug text-slate-600">
              {notChecked.map((n, i) => (
                <li key={i}>{n}</li>
              ))}
            </ul>
          </Section>
        )}
        {(kept.length > 0 || holds.length > 0) && (
          <Section title="Kept on purpose, and what holds up" count={kept.length + holds.length}>
            <ul className="space-y-1.5 text-[13px] leading-snug text-slate-700">
              {kept.map((k, i) => (
                <li key={`k${i}`}>
                  {k.line && <span className="font-display italic">&ldquo;{k.line}&rdquo;</span>}
                  {k.rule && <span className="text-slate-500"> · kept by rule: {k.rule}</span>}
                </li>
              ))}
              {holds.map((h, i) => (
                <li key={`h${i}`} className="text-slate-600">
                  {h.what}
                </li>
              ))}
            </ul>
          </Section>
        )}
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-cream-border/80 pt-3">
        <div role="group" aria-label="Show suggestions" className="inline-flex rounded-lg border border-cream-border bg-cream/60 p-0.5">
          {FILTERS.map((f) => {
            const on = filter.rank === f.id;
            return (
              <button
                key={String(f.id)}
                type="button"
                aria-pressed={on}
                onClick={() => onFilter({ ...filter, rank: f.id })}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs ${on ? 'bg-white text-navy shadow-sm' : 'text-slate-500 hover:text-navy'} ${FOCUS}`}
              >
                {f.id !== 'all' && <span className={`h-1.5 w-1.5 rounded-full ${RANK_TONE[f.id].dot}`} aria-hidden="true" />}
                {f.label}
              </button>
            );
          })}
        </div>
        <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-slate-600">
          <input
            type="checkbox"
            checked={filter.openOnly}
            onChange={(e) => onFilter({ ...filter, openOnly: e.target.checked })}
            className="h-3.5 w-3.5 accent-navy"
          />
          Open only
        </label>
        {(placement.notRecommended > 0 || filter.hideNotRecommended) && (
          <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-slate-600">
            <input
              type="checkbox"
              checked={Boolean(filter.hideNotRecommended)}
              onChange={(e) => onFilter({ ...filter, hideNotRecommended: e.target.checked })}
              className="h-3.5 w-3.5 accent-navy"
            />
            Hide the ones the supervisor does not recommend
          </label>
        )}
        <span className="ml-auto text-xs tabular-nums text-slate-500" role="status">
          {placement.open === 0 ? 'Nothing left to decide' : `${plural(placement.open, 'suggestion', 'suggestions')} left of ${placement.total}`}
        </span>
      </div>
    </section>
  );
}
