/**
 * While the agent works: the turning gear train with the status lines
 * beside it. The current line is prominent with an animated ellipsis; the
 * last few lines sit above it, fading. Below it the time so far, what has
 * been searched, read and found, and the brands without a script. A quiet
 * Cancel.
 */

import { useEffect, useState } from 'react';
import type { ResearchProgress } from '../researchTypes';
import { WorkingGears } from './Gears';
import { elapsedText, noScriptText, plural } from './adResearchFormat';
import { BTN_QUIET } from './adResearchStyles';

interface Props {
  activity: string | null;
  log: string[];
  found: number;
  /** When the request was sent; null until it is. */
  startedAt: number | null;
  progress: ResearchProgress;
  onCancel: () => void;
}

const ELLIPSIS_CSS = `
@keyframes adr-dot { 0%, 20% { opacity: 0.15; } 40%, 100% { opacity: 1; } }
.adr-dots span { animation: adr-dot 1.2s ease-in-out infinite alternate; }
.adr-dots span:nth-child(2) { animation-delay: 0.2s; }
.adr-dots span:nth-child(3) { animation-delay: 0.4s; }
@keyframes adr-line-in { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }
.adr-line-in { animation: adr-line-in 0.32s ease-out both; }
@media (prefers-reduced-motion: reduce) { .adr-dots span, .adr-line-in { animation: none; opacity: 1; } }
`;

const EARLIER = 3;
const FADE = ['opacity-25', 'opacity-45', 'opacity-70'];

/** Ticks every second, so a long quiet step still shows that time is passing. */
function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return <span className="tabular-nums">{elapsedText(now - since)}</span>;
}

export default function WorkingPanel({ activity, log, found, startedAt, progress, onCancel }: Props) {
  const current = activity ?? log[log.length - 1] ?? 'Starting';
  // The lines before the current one (the log ends with the current line).
  const upTo = log.length && log[log.length - 1] === current ? log.length - 1 : log.length;
  const earlier = log.slice(Math.max(0, upTo - EARLIER), upTo);
  const fade = FADE.slice(FADE.length - earlier.length);
  const searched = progress.brandsSearched.length;
  const read = progress.adsRead.length;
  const noScript = noScriptText(progress.noScript);

  return (
    <section
      aria-label="The agent is working"
      className="flex items-center gap-8 rounded-2xl border border-cream-border bg-white/70 px-6 py-6 animate-fade-in motion-reduce:animate-none sm:gap-10 sm:px-8"
    >
      <style>{ELLIPSIS_CSS}</style>
      <WorkingGears size={148} />
      <div className="min-w-0 flex-1">
        <ol className="space-y-1.5 text-sm text-slate-500" aria-hidden="true">
          {earlier.map((line, i) => (
            <li key={`${upTo - earlier.length + i}-${line}`} className={`truncate ${fade[i]}`}>
              {line}
            </li>
          ))}
        </ol>
        <p
          key={`${log.length}-${current}`}
          className="adr-line-in mt-2 truncate font-display text-[22px] leading-snug text-navy"
          role="status"
          aria-live="polite"
        >
          {current}
          <span className="adr-dots" aria-hidden="true">
            <span>.</span>
            <span>.</span>
            <span>.</span>
          </span>
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500">
          {startedAt !== null && <Elapsed since={startedAt} />}
          {searched > 0 && <span className="tabular-nums">{plural(searched, 'brand', 'brands')} searched</span>}
          {read > 0 && <span className="tabular-nums">{plural(read, 'ad', 'ads')} read</span>}
          <span className="tabular-nums">{plural(found, 'reference', 'references')} so far</span>
          <button type="button" onClick={onCancel} className={BTN_QUIET}>
            Cancel
          </button>
        </div>
        {noScript && <p className="mt-2 text-xs text-slate-500">{noScript}</p>}
      </div>
    </section>
  );
}
