/**
 * The ad-format tag of one reference: a small pill that opens a menu of the
 * nine presets. With no tag it reads "Tag format"; choosing a preset sets it
 * at once and closes the menu; "Clear" removes it. When there is no tag and
 * a suggestion, the suggested preset comes first, marked "suggested".
 *
 * Keyboard: Enter, Space or Down opens the menu on the first item; Up and
 * Down move, Home and End jump, Escape or Tab closes, and focus goes back to
 * the pill. Keys pressed inside never reach the reference block's own keys
 * (K, X, arrows).
 */

import { useEffect, useId, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { AD_FORMATS, adFormatLabel } from '../../core/adFormats';
import type { AdFormatId } from '../../core/adFormats';
import { pinnedBarInset } from './adResearchFormat';
import { FOCUS } from './adResearchStyles';

interface Props {
  value: AdFormatId | null;
  suggestion: AdFormatId | null;
  /** May return a promise: the pill shows "Saving" until it settles. */
  onChange: (next: AdFormatId | null) => void | Promise<void>;
  /** Names the reference, for screen readers ("Ad format of Brand: concept"). */
  context: string;
  disabled?: boolean;
}

type Item = { kind: 'format'; id: AdFormatId; suggested: boolean } | { kind: 'clear' };

/** Room the menu needs below the pill before it opens upward instead. */
const MENU_ROOM = 340;

function Caret() {
  return (
    <svg viewBox="0 0 10 10" width="9" height="9" aria-hidden="true" className="shrink-0 opacity-70">
      <path d="M2 3.8 5 6.8l3-3" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function Check() {
  return (
    <svg viewBox="0 0 12 12" width="11" height="11" aria-hidden="true" className="shrink-0 text-navy">
      <path d="M2.5 6.3 5 8.6l4.5-5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export default function FormatTag({ value, suggestion, onChange, context, disabled }: Props) {
  const menuId = useId();
  const [open, setOpen] = useState(false);
  const [up, setUp] = useState(false);
  const [busy, setBusy] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  /** Which item to focus when the menu opens. */
  const startAt = useRef(0);

  const suggested = value === null && suggestion ? suggestion : null;
  const items: Item[] = [
    ...(suggested ? [{ kind: 'format' as const, id: suggested, suggested: true }] : []),
    ...AD_FORMATS.filter((f) => f.id !== suggested).map((f) => ({ kind: 'format' as const, id: f.id, suggested: false })),
    ...(value !== null ? [{ kind: 'clear' as const }] : []),
  ];

  // Focus an item when the menu opens; close it on a click outside.
  useEffect(() => {
    if (!open) return;
    itemRefs.current[Math.max(startAt.current, 0)]?.focus();
    const onDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [open]);

  const openMenu = (focusLast = false) => {
    const r = triggerRef.current?.getBoundingClientRect();
    setUp(Boolean(r && r.bottom + MENU_ROOM > window.innerHeight - pinnedBarInset() && r.top > MENU_ROOM));
    const current = value === null ? -1 : items.findIndex((it) => it.kind === 'format' && it.id === value);
    startAt.current = focusLast ? items.length - 1 : Math.max(current, 0);
    setOpen(true);
  };

  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) requestAnimationFrame(() => triggerRef.current?.focus());
  };

  const choose = async (next: AdFormatId | null) => {
    close(true);
    if (next === value) return;
    setBusy(true);
    try {
      await onChange(next);
    } finally {
      setBusy(false);
    }
  };

  const onTriggerKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (!busy && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      openMenu(e.key === 'ArrowUp');
    }
  };

  const onMenuKey = (e: KeyboardEvent<HTMLDivElement>) => {
    e.stopPropagation();
    const els = itemRefs.current.slice(0, items.length).filter((el): el is HTMLButtonElement => el !== null && el.isConnected);
    const at = els.indexOf(document.activeElement as HTMLButtonElement);
    const move = (i: number) => {
      e.preventDefault();
      els[(i + els.length) % els.length]?.focus();
    };
    switch (e.key) {
      case 'ArrowDown':
        move(at + 1);
        break;
      case 'ArrowUp':
        move(at - 1);
        break;
      case 'Home':
        move(0);
        break;
      case 'End':
        move(els.length - 1);
        break;
      case 'Escape':
        e.preventDefault();
        close(true);
        break;
      case 'Tab':
        close(false);
        break;
    }
  };

  const label = adFormatLabel(value);

  return (
    <div ref={rootRef} className="relative inline-flex shrink-0" onKeyDown={(e) => e.stopPropagation()}>
      <button
        ref={triggerRef}
        type="button"
        // Not disabled while saving: focus comes back here after a choice.
        disabled={disabled}
        aria-busy={busy || undefined}
        onClick={() => {
          if (busy) return;
          if (open) close(false);
          else openMenu();
        }}
        onKeyDown={onTriggerKey}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={`Ad format of ${context}: ${label || 'not tagged'}${busy ? ', saving' : ''}`}
        title={label ? 'Change the ad format' : 'Tag the ad format'}
        className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${busy ? 'cursor-wait opacity-60' : ''} ${
          label
            ? 'border-navy/20 bg-navy/[0.05] text-navy hover:border-navy/40'
            : 'border-dashed border-slate-300 bg-white text-slate-500 hover:border-navy/40 hover:text-navy'
        } ${FOCUS}`}
      >
        {label ? (
          <>
            <span className="text-slate-500">Format</span>
            <span>{label}</span>
          </>
        ) : (
          <span>{busy ? 'Saving' : 'Tag format'}</span>
        )}
        <Caret />
      </button>

      {open && (
        <div
          id={menuId}
          role="menu"
          aria-label={`Ad format of ${context}`}
          onKeyDown={onMenuKey}
          className={`absolute right-0 z-40 w-52 rounded-xl border border-cream-border bg-white py-1 shadow-[0_2px_4px_rgba(30,58,95,0.05),0_16px_36px_-18px_rgba(30,58,95,0.4)] animate-fade-in motion-reduce:animate-none ${
            up ? 'bottom-full mb-1.5' : 'top-full mt-1.5'
          }`}
        >
          {items.map((it, i) => {
            const isClear = it.kind === 'clear';
            const checked = !isClear && it.id === value;
            return (
              <div key={isClear ? 'clear' : it.id} role="none">
                {isClear && <div role="separator" className="my-1 border-t border-cream-border/80" />}
                {it.kind === 'format' && i === 1 && items[0].kind === 'format' && items[0].suggested && (
                  <div role="separator" className="my-1 border-t border-cream-border/80" />
                )}
                <button
                  ref={(el) => {
                    itemRefs.current[i] = el;
                  }}
                  type="button"
                  role={isClear ? 'menuitem' : 'menuitemradio'}
                  aria-checked={isClear ? undefined : checked}
                  tabIndex={-1}
                  onClick={() => void choose(isClear ? null : it.id)}
                  className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13px] transition-colors hover:bg-cream focus:bg-cream focus:outline-none ${
                    isClear ? 'text-slate-500' : 'text-slate-800'
                  }`}
                >
                  <span className="flex w-3 justify-center">{checked && <Check />}</span>
                  <span className="flex-1">{isClear ? 'Clear' : adFormatLabel(it.id)}</span>
                  {it.kind === 'format' && it.suggested && (
                    <span className="text-[11px] font-medium text-[#8a6a0c]">suggested</span>
                  )}
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
