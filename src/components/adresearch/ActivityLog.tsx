/**
 * After a turn: the working area folded into a thin "Activity" disclosure
 * (the status lines of the turn), then the agent's own words as "Notes".
 */

import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { WorkingGears } from './Gears';
import { plural } from './adResearchFormat';

export function ActivityLog({ log }: { log: string[] }) {
  if (log.length === 0) return null;
  const steps = log.filter((l) => l !== 'Thinking');
  return (
    <details className="group rounded-xl border border-cream-border bg-white/60 animate-fade-in motion-reduce:animate-none">
      <summary className="flex cursor-pointer list-none items-center gap-3 rounded-xl px-4 py-2.5 text-sm text-slate-600 hover:text-navy focus:outline-none focus-visible:ring-2 focus-visible:ring-navy/40 [&::-webkit-details-marker]:hidden">
        <span className="opacity-70">
          <WorkingGears size={20} paused />
        </span>
        <span className="font-medium">Activity</span>
        <span className="text-xs text-slate-400">{plural(steps.length, 'step', 'steps')}</span>
        <svg viewBox="0 0 10 10" width="9" height="9" aria-hidden="true" className="ml-auto text-slate-400 transition-transform group-open:rotate-180">
          <path d="M2 3.5 5 6.5 8 3.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </summary>
      <ol className="space-y-1 border-t border-cream-border/70 px-4 py-3 text-[13px] text-slate-600">
        {log.map((line, i) => (
          <li key={i} className={`flex gap-3 ${line === 'Thinking' ? 'text-slate-400' : ''}`}>
            <span className="w-5 shrink-0 text-right text-xs tabular-nums text-slate-300">{i + 1}</span>
            <span className="min-w-0">{line}</span>
          </li>
        ))}
      </ol>
    </details>
  );
}

export function AgentNotes({ texts }: { texts: string[] }) {
  const body = texts.map((t) => t.trim()).filter(Boolean);
  if (body.length === 0) return null;
  return (
    <section aria-label="Notes from the agent" className="animate-fade-in motion-reduce:animate-none">
      <h2 className="font-display text-lg font-medium text-navy">Notes</h2>
      <div className="prose prose-sm prose-slate mt-2 max-w-none prose-p:leading-relaxed prose-li:my-0.5">
        {body.map((t, i) => (
          <Markdown key={i} remarkPlugins={[remarkGfm]}>
            {t}
          </Markdown>
        ))}
      </div>
    </section>
  );
}
