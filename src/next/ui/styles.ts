/**
 * Class strings shared by the engine's screens, Script Writing, Review and
 * the editor. The buttons and inputs are the research module's own
 * (src/next/research/ui/adResearchStyles.ts, left as it is), re-exported so
 * every new screen looks the same; the rest are the page frame and blocks
 * those screens repeat.
 */

export {
  FOCUS,
  BTN_PRIMARY,
  BTN_SECONDARY,
  BTN_QUIET,
  BTN_DANGER,
  INPUT,
  ERROR_BOX,
} from '../research/ui/adResearchStyles';

/** The page: cream, full height. */
export const PAGE = 'min-h-screen bg-cream';
/** The page's column. */
export const COLUMN = 'mx-auto max-w-4xl px-6 pb-16 pt-6';
/** A page title, as the research module's. */
export const TITLE = 'font-display text-[34px] font-medium leading-tight text-navy';
/** The line under a title. */
export const SUBTITLE = 'mt-1 text-sm text-slate-500';
/** A white block with the research module's soft shadow. */
export const CARD =
  'rounded-2xl border border-cream-border bg-white shadow-[0_1px_2px_rgba(30,58,95,0.04),0_18px_40px_-28px_rgba(30,58,95,0.3)]';
/** A small heading inside a block. */
export const CARD_HEADING = 'font-display text-xl text-navy';
/** Text to copy: a command or a code. */
export const CODE_BLOCK =
  'min-w-0 flex-1 overflow-x-auto whitespace-pre rounded-lg border border-cream-border bg-cream px-3 py-2 font-mono text-[13px] text-navy';
/** The status dots: ready, waiting, a problem. */
export const DOT = {
  ok: 'bg-warm-sage',
  wait: 'bg-slate-300 animate-pulse motion-reduce:animate-none',
  bad: 'bg-warm-terracotta',
} as const;
