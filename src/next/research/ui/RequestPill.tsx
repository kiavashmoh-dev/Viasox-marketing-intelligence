/**
 * The request at the top of the page. When it was just sent from the start
 * page, its text flies there from the request box (a FLIP transition: the
 * text is drawn at its final place, then moved back to where it was typed
 * and animated home) while the pill's frame fades in around it.
 */

import { useLayoutEffect, useRef } from 'react';
import { prefersReducedMotion } from './adResearchFormat';

export interface FlipOrigin {
  /** Where the first line of typed text sat, in viewport pixels. */
  left: number;
  top: number;
  /** Font size of the typed text, in pixels. */
  fontSize: number;
}

interface Props {
  text: string;
  /** Requests sent later in the same review ("Ask for more or refine"). */
  followUps?: string[];
  flipFrom?: FlipOrigin | null;
  /** A short tag before the text, such as "Sample". */
  tag?: string | null;
}

const DURATION = 450;
const EASE = 'cubic-bezier(0.22, 1, 0.36, 1)';
const TEXT_SIZE = 15;

export default function RequestPill({ text, followUps = [], flipFrom = null, tag = null }: Props) {
  const frameRef = useRef<HTMLDivElement | null>(null);
  const textRef = useRef<HTMLParagraphElement | null>(null);

  useLayoutEffect(() => {
    const el = textRef.current;
    const frame = frameRef.current;
    if (!flipFrom || !el || !frame || prefersReducedMotion() || typeof el.animate !== 'function') return;
    const last = el.getBoundingClientRect();
    const dx = flipFrom.left - last.left;
    const dy = flipFrom.top - last.top;
    const s = flipFrom.fontSize / TEXT_SIZE;
    const move = el.animate(
      [
        { transform: `translate(${dx}px, ${dy}px) scale(${s})` },
        { transform: 'translate(0, 0) scale(1)' },
      ],
      { duration: DURATION, easing: EASE },
    );
    const fade = frame.animate(
      [
        { backgroundColor: 'rgba(255,255,255,0)', borderColor: 'rgba(232,225,211,0)', boxShadow: '0 0 0 rgba(0,0,0,0)' },
        { backgroundColor: 'rgba(255,255,255,1)', borderColor: 'rgba(232,225,211,1)' },
      ],
      { duration: DURATION, easing: 'ease-out', delay: 120, fill: 'backwards' },
    );
    return () => {
      move.cancel();
      fade.cancel();
    };
    // Runs once, when the pill first appears after a send.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="space-y-2">
      <div
        ref={frameRef}
        className="rounded-2xl border border-cream-border bg-white px-5 py-3.5 shadow-[0_1px_2px_rgba(30,58,95,0.04)]"
      >
        <p ref={textRef} className="origin-top-left whitespace-pre-wrap text-[15px] leading-relaxed text-slate-800">
          {tag && (
            <span className="mr-2 inline-block rounded-full border border-warm-amber/30 bg-warm-amber/10 px-2 py-0.5 align-[2px] text-[11px] font-medium text-[#8a6a0c]">
              {tag}
            </span>
          )}
          {text}
        </p>
      </div>
      {followUps.map((f, i) => (
        <div key={i} className="ml-6 flex gap-2 border-l-2 border-cream-border pl-4 text-sm text-slate-600 animate-fade-in motion-reduce:animate-none">
          <span className="shrink-0 text-slate-400">Then</span>
          <p className="whitespace-pre-wrap">{f}</p>
        </div>
      ))}
    </div>
  );
}
