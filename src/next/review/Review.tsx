/**
 * Review (registry id "review"). Spec:
 * docs/superpowers/specs/2026-12-14-writing-and-review-modules.md, section 6.
 *
 * Start (choose one of the engine's briefs, or upload a Word document; the
 * depth) → Working (the review's progress) → the editor page in review mode,
 * where each suggestion sits on its row: Accept, Accept with my note,
 * Dismiss. The review changes nothing by itself. A brief handed over from
 * Script Writing (engine/reviewHandoff) arrives chosen on Start. Which
 * screen is open, and everything on it, lives in reviewSession.ts.
 */

import { useEffect } from 'react';
import EngineGate from '../engine/EngineGate';
import { takeBriefForReview, useBriefForReview } from '../engine/reviewHandoff';
import BriefEditor from '../editor/BriefEditor';
import { preselectBrief, showStart, useReviewSession } from './reviewSession';
import StartScreen from './ui/StartScreen';
import WorkingScreen from './ui/WorkingScreen';

export interface ReviewProps {
  /** Opens Script Writing. Absent: no link to it. */
  onOpenWriting?: () => void;
}

export default function Review({ onOpenWriting }: ReviewProps) {
  const s = useReviewSession();
  const handed = useBriefForReview();

  // A brief sent from Script Writing: take it (once) and choose it on Start.
  useEffect(() => {
    if (handed === null) return;
    const id = takeBriefForReview();
    if (id) preselectBrief(id);
  }, [handed]);

  const where = s.screen === 'review' ? `review:${s.current?.reviewId ?? ''}` : s.screen;
  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [where]);

  let page;
  if (s.screen === 'review' && s.current) {
    page = <BriefEditor key={s.current.reviewId} briefId={s.current.briefId} mode="review" reviewId={s.current.reviewId} onBack={showStart} />;
  } else if (s.screen === 'working' && s.current) {
    page = <WorkingScreen />;
  } else {
    page = <StartScreen onOpenWriting={onOpenWriting} />;
  }

  return (
    <EngineGate title="Review" subtitle="The engine reads a brief and suggests what to change. Nothing changes until you accept.">
      {page}
    </EngineGate>
  );
}
