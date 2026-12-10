/**
 * ShellSidebar — the left panel. Top to bottom: the app name, the new
 * modules (the only primary items), free space, then towards the bottom the
 * "Outdated modules" disclosure listing every old destination in the old
 * order and grouping, quieter than the new modules, with the old "Upload new
 * data" link at its end.
 *
 * Same look as the old Sidebar (cream panel, navy active item).
 */
import { useEffect, useRef, useState } from 'react';
import type { NextModuleEntry, NextModuleId } from '../next/registry';
import { LEGACY_SECTIONS, OUTDATED_OPEN_KEY } from './legacyModuleList';
import type { LegacyItem, LegacyItemId } from './legacyModuleList';

/** What is showing in the main pane. */
export type ShellLocation =
  | { area: 'next'; id: NextModuleId }
  | { area: 'legacy'; id: LegacyItemId };

interface Props {
  modules: NextModuleEntry[];
  location: ShellLocation;
  onOpenNext: (id: NextModuleId) => void;
  onOpenLegacy: (id: LegacyItemId) => void;
  onUploadNewData: () => void;
}

function readStoredOpen(): boolean {
  try {
    return localStorage.getItem(OUTDATED_OPEN_KEY) === '1';
  } catch {
    return false;
  }
}

export default function ShellSidebar({ modules, location, onOpenNext, onOpenLegacy, onUploadNewData }: Props) {
  const legacyActive = location.area === 'legacy';
  const [open, setOpen] = useState(() => readStoredOpen() || legacyActive);

  // Opens by itself when an outdated module becomes active (adjusted during
  // render, the pattern React recommends over an effect).
  const [seenLegacyActive, setSeenLegacyActive] = useState(legacyActive);
  if (seenLegacyActive !== legacyActive) {
    setSeenLegacyActive(legacyActive);
    if (legacyActive && !open) setOpen(true);
  }

  // Keep the highlighted outdated module in view inside the scrolling list.
  const listRef = useRef<HTMLDivElement>(null);
  const activeLegacyId = legacyActive ? location.id : null;
  useEffect(() => {
    if (!open || !activeLegacyId) return;
    listRef.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest' });
  }, [open, activeLegacyId]);

  // Remember the open state.
  useEffect(() => {
    try {
      localStorage.setItem(OUTDATED_OPEN_KEY, open ? '1' : '0');
    } catch {
      // Storage unavailable: the state is kept for this visit only.
    }
  }, [open]);

  const renderLegacyItem = (item: LegacyItem) => {
    const active = legacyActive && location.id === item.id;
    return (
      <li key={item.id}>
        <button
          type="button"
          onClick={() => onOpenLegacy(item.id)}
          aria-current={active ? 'page' : undefined}
          className={`w-full flex items-center gap-2 ${item.isSubsection ? 'pl-8' : 'pl-3'} pr-3 py-1 rounded-md text-[12px] transition-colors text-left ${
            active
              ? 'bg-navy text-cream shadow-sm font-medium'
              : 'text-slate-500 hover:bg-cream/70 hover:text-navy'
          }`}
        >
          <span className="text-[11px] leading-none shrink-0 opacity-70">{item.icon}</span>
          <span className="truncate">{item.label}</span>
        </button>
      </li>
    );
  };

  return (
    <aside className="w-60 bg-cream-deep border-r border-cream-border flex flex-col shrink-0 h-screen sticky top-0">
      {/* App name */}
      <div className="px-5 py-5 border-b border-cream-border">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-lg bg-navy flex items-center justify-center text-cream font-bold text-sm shrink-0 font-display">
            V
          </div>
          <div className="font-display font-semibold text-navy text-xl leading-none tracking-tight">
            Viasox
          </div>
        </div>
      </div>

      {/* The new modules: the only primary items */}
      <nav className="py-3 px-2" aria-label="Modules">
        <ul className="space-y-0.5">
          {modules.map((m) => {
            const active = location.area === 'next' && location.id === m.id;
            return (
              <li key={m.id}>
                <button
                  type="button"
                  onClick={() => onOpenNext(m.id)}
                  aria-current={active ? 'page' : undefined}
                  className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm font-medium transition-colors text-left ${
                    active ? 'bg-navy text-cream shadow-sm' : 'text-slate-700 hover:bg-cream/70'
                  }`}
                >
                  <span className="text-base leading-none shrink-0">{m.icon}</span>
                  <span className="truncate">{m.label}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </nav>

      {/* Free space */}
      <div className="flex-1" />

      {/* Outdated modules, towards the bottom */}
      <div className="border-t border-cream-border px-2 py-2 flex flex-col min-h-0">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          aria-controls="shell-outdated-modules"
          className="w-full flex items-center gap-2 px-3 py-1.5 rounded-lg text-[12px] font-semibold text-slate-500 hover:bg-cream/70 hover:text-navy transition-colors text-left"
        >
          <span className="flex-1 truncate">Outdated modules</span>
          <span className={`text-[10px] text-slate-400 transition-transform ${open ? 'rotate-90' : ''}`}>▶</span>
        </button>

        {open && (
          <div id="shell-outdated-modules" ref={listRef} className="mt-1 max-h-[55vh] overflow-y-auto pb-1">
            {LEGACY_SECTIONS.map((section, idx) => (
              <div key={section.label || `section-${idx}`} className={idx > 0 ? 'mt-3' : ''}>
                {section.label && (
                  <div className="px-3 mb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                    {section.label}
                  </div>
                )}
                {section.items && <ul className="space-y-0.5">{section.items.map(renderLegacyItem)}</ul>}
                {section.groups && (
                  <div className="space-y-2">
                    {section.groups.map((group) => (
                      <div key={group.label}>
                        <div className="flex items-center gap-2 px-3 py-0.5 text-[12px] font-semibold text-slate-500">
                          <span className="text-[11px] leading-none shrink-0 opacity-70">{group.icon}</span>
                          <span className="truncate">{group.label}</span>
                        </div>
                        <ul className="space-y-0.5">{group.items.map(renderLegacyItem)}</ul>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
            <button
              type="button"
              onClick={onUploadNewData}
              className="mt-3 w-full text-[11px] text-slate-500 hover:text-navy text-left px-3 py-1 hover:bg-cream/70 rounded-md transition-colors"
            >
              ↑ Upload new data
            </button>
          </div>
        )}
      </div>
    </aside>
  );
}
