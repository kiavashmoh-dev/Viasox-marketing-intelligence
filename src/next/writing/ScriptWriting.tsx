/**
 * Script Writing (registry id "writing"). Spec:
 * docs/superpowers/specs/2026-12-14-writing-and-review-modules.md, section 6.
 *
 * Start (the week's Asana screenshot, earlier batches, every brief) → Tasks
 * (the table she corrects, a reference per task, the week's note) → the
 * batch (one card per task while the engine writes) → the editor page per
 * brief, with "Send to review". The whole page sits inside the engine gate.
 * Which screen is open, and everything on it, lives in writingSession.ts,
 * so leaving the module and coming back loses nothing.
 */

import { useEffect } from 'react';
import EngineGate from '../engine/EngineGate';
import { handBriefToReview } from '../engine/reviewHandoff';
import BriefEditor from '../editor/BriefEditor';
import { closeBrief, useWritingSession } from './writingSession';
import BatchScreen from './ui/BatchScreen';
import StartScreen from './ui/StartScreen';
import TasksScreen from './ui/TasksScreen';

export interface ScriptWritingProps {
  /** Opens the Reference Library (from a reference picker with nothing tagged). */
  onOpenLibrary: () => void;
  /** Opens the Review module (the brief is handed over first). Absent: no "Send to review". */
  onOpenReview?: () => void;
}

export default function ScriptWriting({ onOpenLibrary, onOpenReview }: ScriptWritingProps) {
  const s = useWritingSession();
  const where = s.screen === 'brief' ? `brief:${s.briefId}` : s.screen;

  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [where]);

  let page;
  if (s.screen === 'brief' && s.briefId) {
    const briefId = s.briefId;
    page = (
      <BriefEditor
        key={briefId}
        briefId={briefId}
        mode="write"
        onBack={closeBrief}
        onSendToReview={
          onOpenReview
            ? () => {
                handBriefToReview(briefId);
                onOpenReview();
              }
            : undefined
        }
      />
    );
  } else if (s.screen === 'tasks') {
    page = <TasksScreen onOpenLibrary={onOpenLibrary} />;
  } else if (s.screen === 'batch' && s.batchId) {
    page = <BatchScreen />;
  } else {
    page = <StartScreen />;
  }

  return (
    <EngineGate title="Script Writing" subtitle="Read this week's tasks, choose a reference for each, and the engine writes the briefs.">
      {page}
    </EngineGate>
  );
}
