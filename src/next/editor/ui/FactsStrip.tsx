/**
 * The facts strip under the top bar: spoken words, runtime, clips and
 * "n things to check", which opens the checker's warnings, each linked to
 * its row. Warnings never block an edit.
 */

import { useRef, useState } from 'react';
import type { Brief } from '../../engine/engineTypes';
import { clock, labelKey, plural } from '../editorFormat';
import { BTN_QUIET, FOCUS } from '../../ui/styles';

interface Props {
  brief: Brief;
  onShowRow: (rowId: string) => void;
}

export default function FactsStrip({ brief, onShowRow }: Props) {
  const [open, setOpen] = useState(false);
  const toggleRef = useRef<HTMLButtonElement | null>(null);
  const close = () => {
    setOpen(false);
    requestAnimationFrame(() => toggleRef.current?.focus());
  };
  const { facts, warnings } = brief;
  const rowsById = new Map(brief.rows.map((r) => [r.id, r]));
  const runtime = facts.runtimeText || clock(facts.runtime);

  return (
    <div className="text-xs text-slate-500">
      <p className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <span className="tabular-nums">{plural(facts.words, 'spoken word', 'spoken words')}</span>
        <span className="tabular-nums">{runtime} runtime</span>
        {typeof facts.clips === 'number' && <span className="tabular-nums">{plural(facts.clips, 'clip', 'clips')}</span>}
        <span className="tabular-nums">{plural(brief.rows.length, 'row', 'rows')}</span>
        {warnings.length > 0 ? (
          <button
            ref={toggleRef}
            type="button"
            onClick={() => setOpen((o) => !o)}
            aria-expanded={open}
            className={`inline-flex items-center gap-1.5 rounded text-slate-600 hover:text-navy ${FOCUS}`}
          >
            <span className="h-1.5 w-1.5 rounded-full bg-warm-amber" aria-hidden="true" />
            {plural(warnings.length, 'thing to check', 'things to check')}
            <span aria-hidden="true">{open ? '▴' : '▾'}</span>
          </button>
        ) : (
          <span className="inline-flex items-center gap-1.5">
            <span className="h-1.5 w-1.5 rounded-full bg-warm-sage" aria-hidden="true" />
            Nothing to check
          </span>
        )}
      </p>
      {open && warnings.length > 0 && (
        <div
          className="mt-2 rounded-xl border border-cream-border bg-white px-4 py-3"
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.stopPropagation();
              close();
            }
          }}
        >
          <p className="mb-1.5 text-[11px] text-slate-400">The brief&rsquo;s own check. These never block a change.</p>
          <ul className="max-h-64 space-y-1 overflow-y-auto text-[13px] leading-snug text-slate-700">
            {warnings.map((w, i) => {
              const row = w.rowId ? rowsById.get(w.rowId) : undefined;
              return (
                <li key={i} className="flex gap-2">
                  <span
                    className={`mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full ${w.level === 'problem' ? 'bg-warm-terracotta' : 'bg-warm-amber'}`}
                    aria-hidden="true"
                  />
                  <span className="min-w-0">
                    {row && (
                      <button type="button" onClick={() => onShowRow(row.id)} className={`${BTN_QUIET} mr-1.5 font-medium !text-navy`}>
                        {labelKey(row.label)}
                      </button>
                    )}
                    {w.text}
                  </span>
                </li>
              );
            })}
          </ul>
          <button type="button" onClick={close} className={`${BTN_QUIET} mt-2`}>
            Close
          </button>
        </div>
      )}
    </div>
  );
}
