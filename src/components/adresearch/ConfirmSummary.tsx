/**
 * Shown in place of the review once it is confirmed.
 */

import { BTN_PRIMARY, BTN_SECONDARY } from './adResearchStyles';
import { CONFIRM_SUMMARY_ID, plural } from './adResearchFormat';

interface Props {
  kept: number;
  discarded: number;
  sample: boolean;
  onOpenLibrary?: () => void;
  onNewResearch: () => void;
}

export default function ConfirmSummary({ kept, discarded, sample, onOpenLibrary, onNewResearch }: Props) {
  return (
    <section
      id={CONFIRM_SUMMARY_ID}
      tabIndex={-1}
      aria-label="Review confirmed"
      className="rounded-2xl border border-cream-border bg-white px-8 py-10 text-center outline-none shadow-[0_1px_2px_rgba(30,58,95,0.04),0_18px_40px_-28px_rgba(30,58,95,0.3)] animate-slide-up motion-reduce:animate-none"
    >
      <svg viewBox="0 0 40 40" width="40" height="40" aria-hidden="true" className="mx-auto text-warm-sage">
        <circle cx="20" cy="20" r="18" fill="currentColor" fillOpacity="0.08" stroke="currentColor" strokeWidth="1.4" />
        <path d="M13 20.5l4.5 4.5L27 15.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      {sample ? (
        <>
          <p className="mt-4 font-display text-2xl text-navy">Sample review confirmed.</p>
          <p className="mx-auto mt-2 max-w-md text-sm text-slate-600">
            These were sample references, so nothing was saved. With real research, the {plural(kept, 'reference', 'references')} in
            Keeping would now be in the Reference Library.
          </p>
        </>
      ) : (
        <p className="mt-4 font-display text-2xl text-navy">
          {kept} saved to the Reference Library. {discarded} discarded.
        </p>
      )}
      <div className="mt-6 flex flex-wrap justify-center gap-3">
        {onOpenLibrary && !sample && (
          <button type="button" onClick={onOpenLibrary} className={BTN_PRIMARY}>
            Open Reference Library
          </button>
        )}
        <button type="button" onClick={onNewResearch} className={onOpenLibrary && !sample ? `${BTN_SECONDARY} px-4 py-2 text-sm` : BTN_PRIMARY}>
          New research
        </button>
      </div>
    </section>
  );
}
