/** Class strings shared by the Daily Ad Research Agent screen and the
 *  Reference Library (the app's existing button looks, plus a visible
 *  keyboard focus ring). */

export const FOCUS = 'focus:outline-none focus-visible:ring-2 focus-visible:ring-navy/60 focus-visible:ring-offset-2 focus-visible:ring-offset-cream';

export const BTN_PRIMARY = `px-4 py-2 text-sm bg-navy text-cream rounded-lg font-medium hover:bg-navy-deep transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${FOCUS}`;
export const BTN_SECONDARY = `px-3 py-1.5 text-xs text-slate-600 bg-white border border-cream-border rounded-lg hover:border-slate-300 hover:text-slate-800 transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${FOCUS}`;
export const BTN_QUIET = `text-xs text-slate-500 hover:text-navy underline-offset-2 hover:underline rounded ${FOCUS}`;
/** Keep: green tint, matching the Keeping bucket. */
export const BTN_KEEP = `px-3 py-1.5 text-xs font-medium rounded-lg border border-[#bcd3b4] bg-[#eef4eb] text-[#3f6237] hover:bg-[#e2edde] transition-colors ${FOCUS}`;
/** Not using: red tint, matching the Not using bucket. */
export const BTN_REJECT = `px-3 py-1.5 text-xs font-medium rounded-lg border border-[#e7c4ba] bg-[#fbefeb] text-[#9a3f26] hover:bg-[#f7e3dd] transition-colors ${FOCUS}`;
export const BTN_DANGER = `px-3 py-1.5 text-xs bg-red-600 text-white rounded-lg hover:bg-red-700 font-medium ${FOCUS}`;
export const INPUT = 'w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500';
export const ERROR_BOX = 'bg-red-50 border border-red-200 text-red-800 text-sm rounded-xl px-4 py-3';

/** The two bucket hues: slight, tinted, never saturated blocks. */
export const BUCKET_TONE = {
  reject: {
    bg: 'bg-[#fbf1ee]/90',
    border: 'border-[#ecd0c7]',
    active: 'bg-[#f8e2dc] border-[#d99c8a] ring-2 ring-[#e8b6a8]/60',
    heading: 'text-[#9a3f26]',
    chip: 'bg-white border-[#ecd0c7]',
    dot: 'bg-[#d27a61]',
  },
  keep: {
    bg: 'bg-[#f0f5ed]/90',
    border: 'border-[#cddcc6]',
    active: 'bg-[#e2edde] border-[#98b88d] ring-2 ring-[#b7cfae]/60',
    heading: 'text-[#3f6237]',
    chip: 'bg-white border-[#cddcc6]',
    dot: 'bg-warm-sage',
  },
} as const;
