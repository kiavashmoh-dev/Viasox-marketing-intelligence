/**
 * Click-to-type text: a script line or a table cell. Shows the row's text;
 * a click (or Enter) opens a box in place with that text. Enter or leaving
 * the box saves (Shift+Enter is a new line), Escape puts the text back.
 *
 * The box keeps what she typed until the engine has it: while saving it
 * stays open, and if the save fails (the engine offline) her words stay in
 * the box with the reason, and Enter tries again. Her words also live in the
 * brief store's drafts, so leaving the module does not lose them.
 */

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { ActionResult } from '../briefStore';
import { getDraft, setDraft } from '../briefStore';
import { FOCUS } from '../../ui/styles';

interface Props {
  /** The text as the engine last returned it. */
  value: string;
  /** Where her unsaved words are kept. */
  draftKey: string;
  /** What the box is, for screen readers: "Script line, S01 · 03". */
  label: string;
  onSave: (text: string) => Promise<ActionResult>;
  /** What to show when not typing (defaults to the text). */
  children?: ReactNode;
  /** Shown when the text is empty. */
  placeholder?: string;
  /** Told when she starts typing here. */
  onOpen?: () => void;
  disabled?: boolean;
  /** Classes for the text, shared by the view and the box. */
  textClass?: string;
  className?: string;
}

export default function InlineText({
  value,
  draftKey,
  label,
  onSave,
  children,
  placeholder = 'Empty',
  onOpen,
  disabled = false,
  textClass = '',
  className = '',
}: Props) {
  const stored = getDraft(draftKey);
  const [editing, setEditing] = useState(stored !== undefined);
  const [text, setText] = useState(stored ?? value);
  /**
   * The engine's text when the box opened. Only what she changed from it is
   * hers: a box she has not typed in never sends this old text back over a
   * newer one (a rewrite, an accepted suggestion, an undo that landed while
   * it was open); it takes the new text instead.
   */
  const [base, setBase] = useState(value);
  if (editing && value !== base && text === base) {
    setBase(value);
    setText(value);
  }
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const boxRef = useRef<HTMLTextAreaElement | null>(null);
  const viewRef = useRef<HTMLButtonElement | null>(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  // Grow the box with its text.
  useLayoutEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [text, editing]);

  const open = () => {
    if (disabled) return;
    setBase(value);
    setText(getDraft(draftKey) ?? value);
    setFailure(null);
    setEditing(true);
    onOpen?.();
    requestAnimationFrame(() => {
      const el = boxRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      }
    });
  };

  const close = (refocus: boolean) => {
    setDraft(draftKey, null);
    setEditing(false);
    setFailure(null);
    if (refocus) requestAnimationFrame(() => viewRef.current?.focus());
  };

  const save = async (refocus: boolean) => {
    if (saving) return;
    // A box left with only spaces is empty (shown as empty, so saved as empty).
    const out = text.trim() ? text : '';
    // Nothing of hers to send: unchanged, or already what the engine has.
    if (out === value || out === base || (!out && !value.trim())) {
      close(refocus);
      return;
    }
    setSaving(true);
    setFailure(null);
    const r = await onSave(out);
    // Saved: her words are the engine's now, even if this box has gone meanwhile.
    if (r.ok) setDraft(draftKey, null);
    if (!live.current) return;
    setSaving(false);
    if (r.ok) close(refocus);
    else {
      setFailure(r.message);
      requestAnimationFrame(() => boxRef.current?.focus());
    }
  };

  if (!editing) {
    const empty = !value.trim();
    return (
      <button
        ref={viewRef}
        type="button"
        onClick={open}
        disabled={disabled}
        aria-label={`${label}. ${empty ? placeholder : value}. Press Enter to type.`}
        className={`block w-full cursor-text rounded-md px-1.5 py-1 text-left hover:bg-navy/[0.035] disabled:cursor-default ${FOCUS} ${className}`}
      >
        {empty ? <span className="text-slate-300">{placeholder}</span> : (children ?? <span className={`whitespace-pre-wrap ${textClass}`}>{value}</span>)}
      </button>
    );
  }

  return (
    <div className={className}>
      <textarea
        ref={boxRef}
        value={text}
        rows={1}
        aria-label={label}
        readOnly={saving}
        onChange={(e) => {
          setText(e.target.value);
          setDraft(draftKey, e.target.value);
          if (failure) setFailure(null);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            if (!saving) close(true);
          } else if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void save(true);
          }
        }}
        onBlur={() => {
          // Leaving the box saves, unless a save just failed (she decides then).
          if (!failure && !saving) void save(false);
        }}
        className={`block w-full resize-none overflow-hidden rounded-md border bg-white px-1.5 py-1 outline-none ${
          failure ? 'border-warm-terracotta/70 ring-2 ring-warm-terracotta/15' : 'border-navy/30 ring-2 ring-navy/10'
        } ${saving ? 'text-slate-500' : ''} whitespace-pre-wrap ${textClass}`}
      />
      <p className="mt-1 px-1.5 text-[11px] leading-snug" role="status" aria-live="polite">
        {saving ? (
          <span className="text-slate-500">Saving…</span>
        ) : failure ? (
          <span className="text-[#9a3f26]">
            Not saved. {failure} Your words are still here: press Enter to try again, or Escape to drop them.
          </span>
        ) : (
          <span className="text-slate-400">Enter saves · Shift+Enter new line · Escape cancels</span>
        )}
      </p>
    </div>
  );
}
