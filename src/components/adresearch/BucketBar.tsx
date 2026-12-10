/**
 * The two review buckets, pinned to the bottom of the window: Not using on
 * the left (a slight red hue), Keeping on the right (a slight green hue).
 * Everything dropped in stays visible as a chip until the review is
 * confirmed. At the right end: how many are sorted, and Confirm.
 */

import { useState } from 'react';
import type { DragEvent } from 'react';
import type { Candidate, ReviewBucket } from '../../research/researchTypes';
import {
  BUCKET_BAR_ATTR,
  BUCKET_NAMES,
  DRAG_TYPE,
  referenceBrand,
  referenceLabel,
  scrollToReference,
  setCompactDragImage,
} from './adResearchFormat';
import { BTN_PRIMARY, BUCKET_TONE, FOCUS } from './adResearchStyles';

type Side = 'reject' | 'keep';

interface Props {
  candidates: Candidate[];
  /** A reference or chip is being dragged right now. */
  dragging: boolean;
  onDragStart: () => void;
  onDragEnd: () => void;
  onBucket: (key: string, bucket: ReviewBucket) => void;
  onConfirm: () => void;
  confirming: boolean;
  /** Why the last Confirm was refused, or a save problem. */
  message: string | null;
  /** Confirm is not possible right now (a turn is still running). */
  confirmBlocked: string | null;
}

function hasReference(e: DragEvent<HTMLElement>): boolean {
  return Array.from(e.dataTransfer.types).includes(DRAG_TYPE);
}

function Chip({
  c,
  side,
  onBucket,
  onDragStart,
  onDragEnd,
}: {
  c: Candidate;
  side: Side;
  onBucket: (key: string, bucket: ReviewBucket) => void;
  onDragStart: () => void;
  onDragEnd: () => void;
}) {
  const brand = referenceBrand(c.breakdown, c.ad);
  const label = referenceLabel(c.breakdown);
  const tone = BUCKET_TONE[side];
  return (
    <li
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData(DRAG_TYPE, c.key);
        e.dataTransfer.setData('text/plain', `${brand}: ${label}`);
        e.dataTransfer.effectAllowed = 'move';
        setCompactDragImage(e.dataTransfer, brand, label);
        onDragStart();
      }}
      onDragEnd={onDragEnd}
      className={`group/chip flex min-w-0 max-w-full items-center rounded-lg border ${tone.chip} shadow-[0_1px_1px_rgba(30,58,95,0.04)] animate-fade-in motion-reduce:animate-none`}
    >
      <button
        type="button"
        onClick={() => scrollToReference(c.key)}
        title={`${brand}: ${label}. Click to see it.`}
        className={`flex min-w-0 max-w-[19rem] cursor-pointer items-baseline gap-1.5 py-1 pl-2.5 pr-1 text-left text-xs ${FOCUS} rounded-lg`}
      >
        <span className="shrink-0 font-semibold text-slate-800">{brand}</span>
        <span className="truncate text-slate-500">{label}</span>
      </button>
      <button
        type="button"
        onClick={() => onBucket(c.key, 'unsorted')}
        aria-label={`Move ${brand}: ${label} back to the list`}
        title="Move back"
        className={`mr-1 flex h-5 w-5 shrink-0 items-center justify-center rounded text-slate-400 hover:bg-slate-100 hover:text-slate-700 ${FOCUS}`}
      >
        <svg viewBox="0 0 10 10" width="8" height="8" aria-hidden="true">
          <path d="M2 2l6 6M8 2l-6 6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      </button>
    </li>
  );
}

function Bucket({
  side,
  items,
  dragging,
  onBucket,
  onDragStart,
  onDragEnd,
}: {
  side: Side;
  items: Candidate[];
  dragging: boolean;
  onBucket: (key: string, bucket: ReviewBucket) => void;
  onDragStart: () => void;
  onDragEnd: () => void;
}) {
  const [over, setOver] = useState(false);
  const tone = BUCKET_TONE[side];
  const name = BUCKET_NAMES[side];
  return (
    <section
      aria-label={`${name}, ${items.length}`}
      onDragOver={(e) => {
        if (!hasReference(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        if (!over) setOver(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        setOver(false);
      }}
      onDrop={(e) => {
        setOver(false);
        const key = e.dataTransfer.getData(DRAG_TYPE);
        if (!key) return;
        e.preventDefault();
        onBucket(key, side);
        onDragEnd();
      }}
      className={`min-w-0 rounded-xl border px-3 py-2.5 transition-[background-color,border-color,box-shadow] duration-150 ${
        over ? tone.active : `${tone.bg} ${tone.border}`
      } ${dragging && !over ? 'border-dashed' : ''}`}
    >
      <header className="flex items-center gap-2">
        <span className={`h-2 w-2 rounded-full ${tone.dot}`} aria-hidden="true" />
        <h2 className={`text-sm font-semibold ${tone.heading}`}>{name}</h2>
        <span className="text-xs tabular-nums text-slate-500">{items.length}</span>
        {dragging && <span className={`ml-auto text-xs ${tone.heading}`}>Drop here</span>}
      </header>
      {items.length === 0 ? (
        <p className="mt-1.5 text-xs text-slate-500">
          {side === 'keep' ? 'Drag what you want to keep here.' : 'Drag what you are not using here.'}
        </p>
      ) : (
        <ul className="mt-2 flex max-h-[6.75rem] flex-wrap gap-1.5 overflow-y-auto pr-1">
          {items.map((c) => (
            <Chip key={c.key} c={c} side={side} onBucket={onBucket} onDragStart={onDragStart} onDragEnd={onDragEnd} />
          ))}
        </ul>
      )}
    </section>
  );
}

export default function BucketBar({
  candidates,
  dragging,
  onDragStart,
  onDragEnd,
  onBucket,
  onConfirm,
  confirming,
  message,
  confirmBlocked,
}: Props) {
  const rejects = candidates.filter((c) => c.bucket === 'reject');
  const keeps = candidates.filter((c) => c.bucket === 'keep');
  const sorted = rejects.length + keeps.length;
  const total = candidates.length;
  const left = total - sorted;

  return (
    <div
      {...{ [BUCKET_BAR_ATTR]: '' }}
      className="sticky bottom-0 z-30 border-t border-cream-border bg-cream/85 shadow-[0_-12px_32px_-24px_rgba(30,58,95,0.35)] backdrop-blur-md supports-[backdrop-filter]:bg-cream/75"
    >
      <div className="mx-auto grid max-w-4xl grid-cols-2 gap-3 px-6 py-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] lg:items-stretch">
        <Bucket side="reject" items={rejects} dragging={dragging} onBucket={onBucket} onDragStart={onDragStart} onDragEnd={onDragEnd} />
        <Bucket side="keep" items={keeps} dragging={dragging} onBucket={onBucket} onDragStart={onDragStart} onDragEnd={onDragEnd} />
        <div className="col-span-2 flex items-center justify-between gap-3 lg:col-span-1 lg:w-44 lg:flex-col lg:items-stretch lg:justify-center">
          <p className="text-xs text-slate-600 lg:text-center" aria-live="polite">
            <span className="font-semibold tabular-nums text-slate-800">{sorted}</span> of{' '}
            <span className="tabular-nums">{total}</span> sorted
          </p>
          <button
            type="button"
            onClick={onConfirm}
            disabled={confirming || confirmBlocked !== null}
            title={confirmBlocked ?? (left > 0 ? `${left} still to sort` : 'Save what you kept')}
            className={`${BTN_PRIMARY} lg:w-full`}
          >
            {confirming ? 'Confirming' : 'Confirm'}
          </button>
        </div>
      </div>
      {(message || confirmBlocked) && (
        <p
          className={`mx-auto -mt-1 max-w-4xl px-6 pb-2.5 text-xs ${message ? 'text-[#9a3f26]' : 'text-slate-500'}`}
          role="status"
        >
          {message ?? confirmBlocked}
        </p>
      )}
    </div>
  );
}
