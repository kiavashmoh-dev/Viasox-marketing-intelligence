/**
 * What a row is waiting for or having done to it, in words, with a quiet
 * pulse while the engine works. Shown in the row's action place (the table)
 * and beside its script line.
 */

import type { RowState, RowWork } from '../briefStore';
import { BTN_QUIET } from '../../ui/styles';

const WRITING: Record<RowWork, string> = {
  edit: 'Saving',
  line: 'The engine is writing the new line',
  visual: 'The engine is writing the new visual',
  overlay: 'The engine is writing the new on-screen text',
  row: 'The engine is rewriting the row',
  insert: 'The engine is writing the new row',
  delete: 'Deleting',
  suggestion: 'The engine is applying the suggestion',
};

const SAVING: Record<RowWork, string> = {
  edit: 'Saving',
  line: 'Saving',
  visual: 'Saving',
  overlay: 'Saving',
  row: 'Saving',
  insert: 'Adding the row',
  delete: 'Deleting the row',
  suggestion: 'Applying the suggestion',
};

const FAILED: Record<RowWork, string> = {
  edit: 'Not saved.',
  line: 'The new line was not written.',
  visual: 'The new visual was not written.',
  overlay: 'The new on-screen text was not written.',
  row: 'The row was not rewritten.',
  insert: 'The row was not added.',
  delete: 'The row was not deleted.',
  suggestion: 'The suggestion was not applied.',
};

function rowStatusWords(state: RowState): string {
  if (state.phase === 'waiting') return 'Waiting for the change before it';
  if (state.phase === 'writing') return WRITING[state.work];
  if (state.phase === 'saving') return SAVING[state.work];
  return FAILED[state.work];
}

interface Props {
  state: RowState;
  /** For a failure: try again (reopens her box with her words). */
  onRetry?: () => void;
  onDismiss?: () => void;
  compact?: boolean;
}

export default function RowStatus({ state, onRetry, onDismiss, compact = false }: Props) {
  if (state.phase === 'error') {
    return (
      <span className="inline-flex max-w-[28rem] flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] leading-snug text-[#9a3f26]" role="alert">
        <span>
          {rowStatusWords(state)} {!compact && state.message}
        </span>
        {onRetry && (
          <button type="button" onClick={onRetry} className={BTN_QUIET}>
            Try again
          </button>
        )}
        {onDismiss && (
          <button type="button" onClick={onDismiss} className={BTN_QUIET}>
            Close
          </button>
        )}
      </span>
    );
  }
  const working = state.phase !== 'waiting';
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[11px] text-slate-500" role="status">
      <span
        className={`h-1.5 w-1.5 shrink-0 rounded-full ${working ? 'bg-warm-amber animate-pulse motion-reduce:animate-none' : 'bg-slate-300'}`}
        aria-hidden="true"
      />
      {rowStatusWords(state)}
      {working ? '…' : ''}
    </span>
  );
}
