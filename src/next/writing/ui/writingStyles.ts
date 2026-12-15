/** Class strings only Script Writing uses (the shared ones are in src/next/ui/styles.ts). */

/** The top line of every page: Back on the left, the module's name on the right. */
export const TOP_BAR = 'flex items-center justify-between gap-4 px-6 pt-5';
export const BACK = 'flex items-center gap-1 rounded text-sm text-slate-500 hover:text-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-navy/60 focus-visible:ring-offset-2 focus-visible:ring-offset-cream';

/** A table cell's input: quiet until hovered or focused. */
export const CELL =
  'w-full min-w-0 rounded-md border border-transparent bg-transparent px-2 py-1.5 text-sm text-slate-800 placeholder:text-slate-400 transition-colors hover:border-cream-border focus:border-navy/40 focus:bg-white focus:outline-none focus:ring-2 focus:ring-navy/15';
/** A cell that still needs her answer. */
export const CELL_NEEDED = '!border-[#e7c4ba] !bg-[#fbf1ee]';

/** A section heading on a page. */
export const SECTION_HEADING = 'font-display text-xl text-navy';
/** The small grey words beside a heading. */
export const SECTION_META = 'text-xs tabular-nums text-slate-500';

/** A quiet notice: amber tint. */
export const NOTE_BOX = 'rounded-lg border border-[#ead9a8] bg-[#fbf6e6] px-3 py-2 text-sm text-[#6b5410]';

/** The small dots beside a task's stage. */
export const STAGE_DOT = {
  wait: 'bg-slate-300',
  work: 'bg-warm-amber animate-pulse motion-reduce:animate-none',
  ok: 'bg-warm-sage',
  ask: 'bg-navy',
  bad: 'bg-warm-terracotta',
} as const;
