/**
 * Everything the concept-breakdown skill reports for one reference, as one
 * two-column table. Shared with the Reference Library.
 */

import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { AdBreakdown } from '../../research/researchTypes';
import { PARAMETER_LABELS, changedParameterLabel, copyText, productLabel } from './adResearchFormat';
import { FOCUS } from './adResearchStyles';

function Row({ label, children, last = false }: { label: string; children: ReactNode; last?: boolean }) {
  return (
    <tr className={`align-top ${last ? '' : 'border-b border-cream-border/70'}`}>
      <th scope="row" className="w-[8.5rem] py-2.5 pr-4 text-left text-xs font-medium text-slate-500 sm:w-40">
        {label}
      </th>
      <td className="py-2.5 text-[13px] leading-relaxed text-slate-800">{children}</td>
    </tr>
  );
}

function Text({ value }: { value: string }) {
  return value.trim() ? <p className="whitespace-pre-wrap">{value}</p> : <p className="text-slate-400">Not given</p>;
}

function AdName({ name }: { name: string }) {
  const codeRef = useRef<HTMLElement | null>(null);
  const [state, setState] = useState<'idle' | 'copied' | 'selected' | 'failed'>('idle');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const onCopy = async () => {
    const result = await copyText(name, codeRef.current);
    setState(result);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setState('idle'), 2500);
  };
  return (
    <div>
      <div className="flex items-start gap-2">
        <code
          ref={codeRef}
          className="min-w-0 flex-1 break-all rounded-md border border-cream-border bg-cream/70 px-2 py-1 font-mono text-[12px] text-slate-800"
        >
          {name}
        </code>
        <button
          type="button"
          onClick={onCopy}
          className={`shrink-0 rounded-md border border-cream-border bg-white px-2.5 py-1 text-xs text-slate-600 hover:border-slate-300 hover:text-navy ${FOCUS}`}
        >
          {state === 'copied' ? 'Copied' : 'Copy'}
        </button>
      </div>
      <p className="mt-1 text-xs text-slate-500" role="status">
        {state === 'selected' && 'The name is selected. Press Cmd+C or Ctrl+C to copy it.'}
        {state === 'failed' && 'Copying did not work. Select the name and copy it by hand.'}
      </p>
    </div>
  );
}

export default function ReferenceTable({ breakdown: b }: { breakdown: AdBreakdown }) {
  const params = Object.keys(PARAMETER_LABELS) as (keyof typeof PARAMETER_LABELS)[];
  return (
    <table className="w-full border-collapse">
      <caption className="sr-only">The concept breakdown</caption>
      <tbody>
        {params.map((p) => (
          <Row key={p} label={PARAMETER_LABELS[p]}>
            <Text value={b[p]} />
          </Row>
        ))}
        <Row label="Their line">
          {b.angleEvidence.trim() ? (
            <blockquote className="border-l-2 border-warm-amber/60 pl-3 font-display text-[15px] italic leading-snug text-slate-700">
              {b.angleEvidence}
            </blockquote>
          ) : (
            <p className="text-slate-400">Not given</p>
          )}
        </Row>
        <Row label="Their hypothesis">
          <Text value={b.theirHypothesis} />
        </Row>
        <Row label="Our version">
          <Text value={b.ourHypothesis} />
          <p className="mt-1.5 flex flex-wrap gap-1.5 text-xs">
            <span className="rounded-full border border-navy/15 bg-navy/[0.04] px-2 py-0.5 font-medium text-navy">
              {productLabel(b.ourProduct)}
            </span>
            <span className="rounded-full border border-cream-border bg-cream px-2 py-0.5 text-slate-600">
              {changedParameterLabel(b.changedParameter)}
            </span>
          </p>
        </Row>
        <Row label="Ad name" last={!b.notes.trim()}>
          {b.adName.trim() ? <AdName name={b.adName} /> : <p className="text-slate-400">Not given</p>}
        </Row>
        {b.notes.trim() && (
          <Row label="Notes" last>
            <Text value={b.notes} />
          </Row>
        )}
      </tbody>
    </table>
  );
}
