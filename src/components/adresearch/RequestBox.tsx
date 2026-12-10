/**
 * The request box: an auto-growing text area with the navy send button.
 * Enter sends, Shift+Enter makes a new line. Two sizes: the large one on
 * the start page and the slim "Ask for more or refine" one.
 */

import { useLayoutEffect, useRef } from 'react';
import type { KeyboardEvent, RefObject } from 'react';
import { FOCUS } from './adResearchStyles';

interface Props {
  value: string;
  onChange: (value: string) => void;
  onSend: () => void;
  placeholder: string;
  /** Why sending is not possible right now (the button is disabled). */
  disabledReason?: string | null;
  size?: 'large' | 'slim';
  /** Hides the typed text (while it flies to the top). */
  ghost?: boolean;
  textareaRef?: RefObject<HTMLTextAreaElement | null>;
  autoFocus?: boolean;
  label: string;
}

const MAX_HEIGHT = { large: 240, slim: 160 };

export default function RequestBox({
  value,
  onChange,
  onSend,
  placeholder,
  disabledReason = null,
  size = 'large',
  ghost = false,
  textareaRef,
  autoFocus = false,
  label,
}: Props) {
  const ownRef = useRef<HTMLTextAreaElement | null>(null);
  const ref = textareaRef ?? ownRef;
  const canSend = value.trim().length > 0 && !disabledReason;

  // Grow with the text, up to a cap, then scroll inside.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, MAX_HEIGHT[size])}px`;
  }, [value, size, ref]);

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      if (canSend) onSend();
    }
  };

  const large = size === 'large';
  return (
    <div
      className={`group/box relative flex items-end gap-2 border bg-white transition-[border-color,box-shadow] duration-200 focus-within:border-navy/35 ${
        large
          ? 'rounded-2xl border-cream-border p-3 pl-5 shadow-[0_1px_2px_rgba(30,58,95,0.05),0_18px_40px_-24px_rgba(30,58,95,0.28)] focus-within:shadow-[0_1px_2px_rgba(30,58,95,0.06),0_22px_48px_-24px_rgba(30,58,95,0.36)]'
          : 'rounded-xl border-cream-border p-1.5 pl-3.5 shadow-[0_1px_2px_rgba(30,58,95,0.04)]'
      }`}
    >
      <label className="sr-only" htmlFor={`adr-request-${size}`}>
        {label}
      </label>
      <textarea
        id={`adr-request-${size}`}
        ref={ref}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={onKeyDown}
        rows={1}
        autoFocus={autoFocus}
        placeholder={placeholder}
        spellCheck
        className={`min-w-0 flex-1 resize-none bg-transparent leading-relaxed text-slate-800 placeholder:text-slate-400 focus:outline-none ${
          large ? 'py-2 text-[17px]' : 'py-1.5 text-sm'
        } ${ghost ? 'text-transparent caret-transparent placeholder:text-transparent' : ''}`}
      />
      <button
        type="button"
        onClick={onSend}
        disabled={!canSend}
        title={disabledReason ?? (value.trim() ? 'Send (Enter)' : 'Type a request first')}
        aria-label="Send"
        className={`flex shrink-0 items-center justify-center rounded-xl bg-navy text-cream transition-[background-color,opacity,transform] duration-150 hover:bg-navy-deep active:scale-95 disabled:cursor-not-allowed disabled:opacity-30 ${
          large ? 'h-11 w-11' : 'h-8 w-8 rounded-lg'
        } ${FOCUS}`}
      >
        <svg viewBox="0 0 16 16" width={large ? 16 : 13} height={large ? 16 : 13} aria-hidden="true">
          <path d="M8 13V3M3.5 7.5 8 3l4.5 4.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
    </div>
  );
}
