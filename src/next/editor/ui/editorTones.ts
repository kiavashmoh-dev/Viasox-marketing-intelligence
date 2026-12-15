/** The rank colours a suggestion wears: terracotta, amber, slate. */

export const RANK_TONE: Record<1 | 2 | 3, { border: string; pill: string; dot: string }> = {
  1: { border: 'border-l-warm-terracotta', pill: 'bg-[#fbefeb] text-[#9a3f26] border-[#ecd0c7]', dot: 'bg-warm-terracotta' },
  2: { border: 'border-l-warm-amber', pill: 'bg-[#fbf5e3] text-[#7a5d0c] border-[#eadcae]', dot: 'bg-warm-amber' },
  3: { border: 'border-l-slate-300', pill: 'bg-slate-50 text-slate-600 border-slate-200', dot: 'bg-slate-400' },
};
