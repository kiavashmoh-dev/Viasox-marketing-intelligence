/**
 * The small boxes that open under a row: an instruction for the engine
 * ("What should change?" / "What should this row say?"), and the one-time
 * question before a row is deleted. Enter or Cmd+Enter sends (Shift+Enter is
 * a new line); Escape closes. Her words are kept in the brief store's drafts
 * until they are sent, so closing the box by accident loses nothing.
 */

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { getDraft, setDraft } from '../briefStore';
import { BTN_DANGER, BTN_PRIMARY, BTN_QUIET, BTN_SECONDARY } from '../../ui/styles';

interface InstructionProps {
  /** "What should change?" */
  question: string;
  /** The text that will be replaced, shown above the box. */
  current?: ReactNode;
  currentLabel?: string;
  draftKey: string;
  /** The send button's words: "Rewrite", "Write it". */
  sendLabel: string;
  /** May she send with nothing typed? */
  allowEmpty?: boolean;
  placeholder?: string;
  /** A failure from the last try, shown under the box. */
  error?: string | null;
  onSend: (instruction: string) => void;
  onClose: () => void;
  /** A second action beside the send button ("Add an empty row"). */
  extra?: { label: string; onClick: () => void };
}

export function InstructionBox({
  question,
  current,
  currentLabel = 'Now',
  draftKey,
  sendLabel,
  allowEmpty = false,
  placeholder,
  error,
  onSend,
  onClose,
  extra,
}: InstructionProps) {
  const [text, setText] = useState(() => getDraft(draftKey) ?? '');
  const ref = useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => {
    ref.current?.focus();
  }, []);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.max(el.scrollHeight, 44)}px`;
  }, [text]);

  const canSend = allowEmpty || text.trim().length > 0;
  const send = () => {
    if (!canSend) return;
    onSend(text.trim());
  };

  return (
    <div
      className="rounded-xl border border-cream-border bg-cream/60 px-4 py-3"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }
      }}
    >
      {current !== undefined && (
        <div className="mb-2.5">
          <p className="text-[11px] font-medium uppercase tracking-wide text-slate-400">{currentLabel}</p>
          <div className="mt-0.5 whitespace-pre-wrap text-[13px] leading-snug text-slate-600">{current}</div>
        </div>
      )}
      <label className="block text-xs font-medium text-navy" htmlFor={`box-${draftKey}`}>
        {question}
      </label>
      <textarea
        id={`box-${draftKey}`}
        ref={ref}
        value={text}
        rows={1}
        placeholder={placeholder}
        onChange={(e) => {
          setText(e.target.value);
          setDraft(draftKey, e.target.value || null);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            send();
          }
        }}
        className="mt-1.5 block w-full resize-none overflow-hidden rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-navy/25"
      />
      {error && (
        <p className="mt-2 text-xs text-[#9a3f26]" role="alert">
          {error}
        </p>
      )}
      <div className="mt-2.5 flex flex-wrap items-center gap-3">
        <button type="button" onClick={send} disabled={!canSend} className={`${BTN_PRIMARY} !px-3 !py-1.5 !text-xs`}>
          {sendLabel}
        </button>
        {extra && (
          <button type="button" onClick={extra.onClick} className={BTN_SECONDARY}>
            {extra.label}
          </button>
        )}
        <button type="button" onClick={onClose} className={BTN_QUIET}>
          Close
        </button>
        <span className="ml-auto text-[11px] text-slate-400">Enter sends · Shift+Enter new line · Escape closes</span>
      </div>
    </div>
  );
}

interface ConfirmProps {
  /** "Delete S01 · 05?" */
  question: string;
  detail?: ReactNode;
  confirmLabel: string;
  onConfirm: () => void;
  onClose: () => void;
}

export function ConfirmBox({ question, detail, confirmLabel, onConfirm, onClose }: ConfirmProps) {
  const ref = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    ref.current?.focus();
  }, []);
  return (
    <div
      role="alertdialog"
      aria-label={question}
      className="rounded-xl border border-[#ecd0c7] bg-[#fbf1ee]/80 px-4 py-3"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <p className="text-sm font-medium text-[#9a3f26]">{question}</p>
      {detail && <div className="mt-1 whitespace-pre-wrap text-[13px] leading-snug text-slate-600">{detail}</div>}
      <div className="mt-2.5 flex items-center gap-3">
        <button ref={ref} type="button" onClick={onConfirm} className={BTN_DANGER}>
          {confirmLabel}
        </button>
        <button type="button" onClick={onClose} className={BTN_SECONDARY}>
          Keep it
        </button>
      </div>
    </div>
  );
}
