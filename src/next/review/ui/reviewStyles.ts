/** Class strings only Review uses (the shared ones are in src/next/ui/styles.ts). */

/** A small grey count or note beside a heading. */
export const HEADING_META = 'text-xs tabular-nums text-slate-500';

/** A quiet notice: amber tint. */
export const NOTE_BOX = 'rounded-lg border border-[#ead9a8] bg-[#fbf6e6] px-3 py-2 text-sm text-[#6b5410]';

/** The small status dots. */
export const STATUS_DOT = {
  work: 'bg-warm-amber animate-pulse motion-reduce:animate-none',
  ok: 'bg-warm-sage',
  bad: 'bg-warm-terracotta',
} as const;

/** A small tag on a brief's row ("Reviewed", "From Script Writing"). */
export const TAG = 'inline-flex items-center rounded-full border border-cream-border bg-cream/70 px-2 py-0.5 text-[11px] text-slate-600';
