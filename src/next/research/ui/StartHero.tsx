/**
 * The start page: a tall centred hero with the headline, one quiet line,
 * the request box and the status line, over large slow line-art gears.
 */

import type { ReactNode, RefObject } from 'react';
import { HeroGears } from './Gears';
import RequestBox from './RequestBox';
import { FOCUS } from './adResearchStyles';

interface Props {
  draft: string;
  onDraft: (value: string) => void;
  onSend: () => void;
  disabledReason: string | null;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  /** The request is flying to the top: fade out, hide the typed text. */
  leaving: boolean;
  statusLine: ReactNode;
  /** An open review from before, to finish sorting. */
  openReview: { title: string; count: number } | null;
  onContinue: () => void;
  error: string | null;
}

export default function StartHero({
  draft,
  onDraft,
  onSend,
  disabledReason,
  textareaRef,
  leaving,
  statusLine,
  openReview,
  onContinue,
  error,
}: Props) {
  return (
    <section
      aria-label="Start research"
      className={`relative isolate flex min-h-[calc(100vh-3.5rem)] items-center justify-center overflow-hidden px-6 pb-24 pt-10 transition-opacity duration-300 ease-out ${
        leaving ? 'pointer-events-none opacity-0' : 'opacity-100'
      }`}
    >
      <HeroGears />
      <div className="relative w-full max-w-3xl">
        <h1 className="text-balance text-center font-display text-[42px] font-normal leading-[1.1] tracking-[-0.02em] text-navy sm:text-[52px]">
          What should we research today?
        </h1>
        <p className="mx-auto mt-4 max-w-md text-center text-[15px] leading-relaxed text-slate-500">
          Name brands, products or a kind of ad. The agent finds them in TrendTrack and breaks each one down for you to sort.
        </p>

        <div className="mx-auto mt-10 max-w-2xl">
          <RequestBox
            value={draft}
            onChange={onDraft}
            onSend={onSend}
            disabledReason={disabledReason}
            textareaRef={textareaRef}
            ghost={leaving}
            autoFocus
            label="Your research request"
            placeholder="Ten recent video ads from compression sock brands"
          />
        </div>

        <div className="mx-auto mt-4 max-w-2xl px-1">{statusLine}</div>

        {error && (
          <p className="mx-auto mt-4 max-w-2xl rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800" role="alert">
            {error}
          </p>
        )}

        {openReview && (
          <div className="mt-10 flex justify-center">
            <button
              type="button"
              onClick={onContinue}
              className={`group inline-flex max-w-full items-center gap-3 rounded-full border border-cream-border bg-white/80 py-2 pl-4 pr-3 text-sm text-slate-600 backdrop-blur-sm transition-colors hover:border-navy/30 hover:text-navy ${FOCUS}`}
            >
              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-warm-amber" aria-hidden="true" />
              <span className="truncate">
                Continue sorting: <span className="font-medium text-slate-800 group-hover:text-navy">{openReview.title}</span>{' '}
                ({openReview.count} {openReview.count === 1 ? 'reference' : 'references'})
              </span>
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
