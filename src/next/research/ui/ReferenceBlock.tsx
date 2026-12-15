/**
 * One reference: a white block with its header (brand, concept, the stats
 * TrendTrack gave, Watch), the video in place when opened, and the
 * breakdown table. With `review` it also gets the sorting controls: drag by
 * the header, the Not using and Keep buttons, and the keys. Shared with the
 * Reference Library, which passes no `review` and puts the note editor in
 * `extra`.
 */

import { useRef, useState } from 'react';
import type { DragEvent, KeyboardEvent, ReactNode } from 'react';
import type { AdBreakdown, ResearchAd, ReviewBucket } from '../researchTypes';
import MediaBox from './MediaBox';
import ReferenceTable from './ReferenceTable';
import {
  BUCKET_NAMES,
  DRAG_TYPE,
  headerStats,
  keyAction,
  pinnedBarInset,
  referenceBrand,
  referenceDomId,
  referenceLabel,
  revealElement,
  setCompactDragImage,
} from './adResearchFormat';
import { BTN_KEEP, BTN_REJECT, BTN_QUIET, BUCKET_TONE, FOCUS } from './adResearchStyles';

export interface ReferenceReview {
  bucket: ReviewBucket;
  /** `viaKey` is true when a key on the focused block did it. */
  onBucket: (bucket: ReviewBucket, viaKey?: boolean) => void;
  onDragStart?: () => void;
  onDragEnd?: () => void;
  /** The ad-format tag, shown in the footer once it is in Keeping. */
  formatTag?: ReactNode;
}

interface Props {
  /** The reference's key (library key). */
  refKey: string;
  ad: ResearchAd | null;
  breakdown: AdBreakdown;
  /** The Reference Library already holds it. */
  inLibrary?: boolean;
  sample?: boolean;
  /** Sorting controls (review screen only). */
  review?: ReferenceReview;
  /** Content under the table (the Library's note editor). */
  extra?: ReactNode;
  /** Controls at the bottom right when there is no review (the Library's Remove). */
  actions?: ReactNode;
  /** Fade and rise in when it first appears. */
  animateIn?: boolean;
}

function Grip() {
  return (
    <svg viewBox="0 0 10 16" width="10" height="16" aria-hidden="true" className="shrink-0 text-slate-300 group-hover/header:text-slate-400">
      {[3, 8, 13].map((y) => (
        <g key={y} fill="currentColor">
          <circle cx="2.5" cy={y} r="1.3" />
          <circle cx="7.5" cy={y} r="1.3" />
        </g>
      ))}
    </svg>
  );
}

function PlayIcon({ open }: { open: boolean }) {
  return open ? (
    <svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true">
      <path d="M2.5 2.5 9.5 9.5 M9.5 2.5 2.5 9.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  ) : (
    <svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true">
      <path d="M3 1.8v8.4L10 6z" fill="currentColor" />
    </svg>
  );
}

export default function ReferenceBlock({ refKey, ad, breakdown, inLibrary, sample, review, extra, actions, animateIn }: Props) {
  const [watching, setWatching] = useState(false);
  /** Opened with a click or key: start playing at once. */
  const [autoPlay, setAutoPlay] = useState(false);
  const mediaRef = useRef<HTMLDivElement | null>(null);

  const brand = referenceBrand(breakdown, ad);
  const label = referenceLabel(breakdown);
  const stats = ad ? headerStats(ad.stats) : [];
  const sorted = review && review.bucket !== 'unsorted' ? review.bucket : null;
  const mediaWord = ad && ad.mediaType === 'image' ? 'image' : 'video';

  const toggleWatch = () => {
    if (!ad) return;
    const next = !watching;
    setWatching(next);
    setAutoPlay(next);
    if (next) requestAnimationFrame(() => revealElement(mediaRef.current, pinnedBarInset()));
  };

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const action = keyAction(e);
    if (!action) return;
    // Buttons inside the block keep Enter and Space; letters and arrows are ours.
    if (action === 'watch') {
      if (!ad) return;
      e.preventDefault();
      toggleWatch();
      return;
    }
    if (!review) return;
    e.preventDefault();
    review.onBucket(action === 'keep' ? 'keep' : 'reject', true);
  };

  const onDragStart = (e: DragEvent<HTMLElement>) => {
    if (!review) return;
    e.dataTransfer.setData(DRAG_TYPE, refKey);
    e.dataTransfer.setData('text/plain', `${brand}: ${label}`);
    e.dataTransfer.effectAllowed = 'move';
    setCompactDragImage(e.dataTransfer, brand, label);
    review.onDragStart?.();
  };

  const tone = sorted ? BUCKET_TONE[sorted] : null;

  return (
    <article
      id={referenceDomId(refKey)}
      tabIndex={0}
      onKeyDown={onKeyDown}
      aria-label={`${brand}: ${label}${sorted ? `, in ${BUCKET_NAMES[sorted]}` : ''}`}
      // relative + focus-within:z-20: the slide-up animation leaves a transform, so each block
      // is its own stacking context; raise the one whose format menu is open over the next.
      className={`group relative scroll-mt-24 rounded-2xl focus-within:z-20 border bg-white transition-[opacity,box-shadow,border-color] duration-300 ${
        sorted ? 'border-cream-border/80 shadow-none' : 'border-cream-border shadow-[0_1px_2px_rgba(30,58,95,0.04),0_8px_24px_-16px_rgba(30,58,95,0.18)]'
      } focus:outline-none focus-visible:border-navy/40 focus-visible:ring-2 focus-visible:ring-navy/25 ${animateIn ? 'animate-slide-up motion-reduce:animate-none' : ''}`}
    >
      <header
        draggable={Boolean(review)}
        onDragStart={onDragStart}
        onDragEnd={() => review?.onDragEnd?.()}
        title={review ? 'Drag into Not using or Keeping' : undefined}
        className={`group/header flex items-start gap-3 px-5 pb-3 pt-4 ${review ? 'cursor-grab active:cursor-grabbing' : ''}`}
      >
        {review && (
          <span className="mt-1.5">
            <Grip />
          </span>
        )}
        <div className={`min-w-0 flex-1 transition-opacity duration-300 ${sorted ? 'opacity-55 group-hover:opacity-80' : ''}`}>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="text-[13px] font-semibold text-navy">{brand}</span>
            {sample && (
              <span className="rounded-full border border-warm-amber/30 bg-warm-amber/10 px-2 py-0.5 text-[11px] font-medium text-[#8a6a0c]">
                Sample
              </span>
            )}
            {inLibrary && (
              <span className="rounded-full border border-navy/15 bg-navy/[0.04] px-2 py-0.5 text-[11px] font-medium text-navy">
                Already in your library
              </span>
            )}
          </div>
          <h3 className="mt-0.5 font-display text-[19px] font-medium leading-snug text-slate-900">
            {ad ? (
              <button type="button" onClick={toggleWatch} className={`text-left hover:text-navy ${FOCUS} rounded`}>
                {label}
              </button>
            ) : (
              label
            )}
          </h3>
          {stats.length > 0 && (
            <dl className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-500">
              {stats.map((s) => (
                <div key={s.label} className="flex gap-1">
                  <dt>{s.label}</dt>
                  <dd
                    className={`font-medium tabular-nums ${
                      s.trend === 'up' ? 'text-[#3f6237]' : s.trend === 'down' ? 'text-[#9a3f26]' : 'text-slate-700'
                    }`}
                  >
                    {s.value}
                  </dd>
                </div>
              ))}
            </dl>
          )}
        </div>
        <div className="flex shrink-0 flex-col items-end gap-2">
          {ad && (
            <button
              type="button"
              onClick={toggleWatch}
              aria-expanded={watching}
              className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                watching
                  ? 'border-navy bg-navy text-cream hover:bg-navy-deep'
                  : 'border-cream-border bg-white text-navy hover:border-navy/40'
              } ${FOCUS}`}
            >
              <PlayIcon open={watching} />
              {watching ? 'Close' : mediaWord === 'image' ? 'View' : 'Watch'}
            </button>
          )}
          {sorted && tone && (
            <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${tone.chip} ${tone.heading}`}>
              <span className={`h-1.5 w-1.5 rounded-full ${tone.dot}`} aria-hidden="true" />
              In {BUCKET_NAMES[sorted]}
            </span>
          )}
        </div>
      </header>

      <div className={`transition-opacity duration-300 ${sorted ? 'opacity-55 group-hover:opacity-90 group-focus-within:opacity-90' : ''}`}>
        {watching && ad && (
          <div ref={mediaRef} className="px-5 pb-4">
            <MediaBox key={ad.mediaUrl ?? ad.key} ad={ad} autoPlay={autoPlay} />
          </div>
        )}
        {!ad && (
          <p className="mx-5 mb-3 rounded-lg border border-cream-border bg-cream/60 px-3 py-2 text-xs text-slate-600">
            TrendTrack did not return this ad in the conversation, so there is no video to show.
          </p>
        )}

        <div className="px-5 pb-2">
          <ReferenceTable breakdown={breakdown} />
        </div>

        {extra && <div className="px-5 pb-4">{extra}</div>}
      </div>

      {review ? (
        <footer className="flex flex-wrap items-center gap-2 border-t border-cream-border/70 px-5 py-3">
          {sorted ? (
            <>
              <p className="text-xs text-slate-500">Sorted into {BUCKET_NAMES[sorted]}.</p>
              <button type="button" onClick={() => review.onBucket('unsorted')} className={`${BTN_QUIET} ml-1`}>
                Move back
              </button>
              {sorted === 'keep' && review.formatTag && <div className="ml-auto">{review.formatTag}</div>}
            </>
          ) : (
            <>
              <button type="button" onClick={() => review.onBucket('reject')} className={BTN_REJECT}>
                Not using
              </button>
              <p className="hidden flex-1 text-center text-[11px] text-slate-400 group-focus-within:block group-focus:block sm:group-focus:block">
                X or ←: Not using · K or →: Keep · W: {mediaWord === 'image' ? 'view' : 'watch'}
              </p>
              <button type="button" onClick={() => review.onBucket('keep')} className={`${BTN_KEEP} ml-auto`}>
                Keep
              </button>
            </>
          )}
        </footer>
      ) : (
        actions && <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-cream-border/70 px-5 py-3">{actions}</footer>
      )}
    </article>
  );
}
