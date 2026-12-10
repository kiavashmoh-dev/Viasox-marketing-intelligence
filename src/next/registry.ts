/**
 * The new modules the shell shows in its left panel, in order.
 *
 * This file is one of the shell's two doors (the other is the dynamic import
 * of src/legacy/LegacyApp). Everything in src/next/ imports only src/next/**
 * and packages; nothing here touches the old engine, prompts, brain, memory
 * or storage.
 *
 * Adding a module: write it under src/next/, then add one entry below. Each
 * entry adapts the module's own props to the shell's contract, so the
 * modules keep their props and the shell stays ignorant of them.
 */
import { createElement } from 'react';
import type { ComponentType } from 'react';

export type NextModuleId = 'adresearch' | 'reflibrary';

/** What the shell hands every new module. */
export interface NextModuleProps {
  /** The Claude key the user typed (sessionStorage `claude_api_key`). */
  apiKey: string;
  /** The team password, in memory only (the TrendTrack proxy's access code). */
  accessCode: string;
  /** Opens another new module. */
  onOpen: (id: NextModuleId) => void;
}

export interface NextModuleEntry {
  id: NextModuleId;
  label: string;
  icon: string;
  load: () => Promise<{ default: ComponentType<NextModuleProps> }>;
}

/** The module the app opens on after the key screen. */
export const DEFAULT_NEXT_MODULE: NextModuleId = 'adresearch';

export const NEXT_MODULES: NextModuleEntry[] = [
  {
    id: 'adresearch',
    label: 'Daily Ad Research Agent',
    icon: '🔎',
    load: () =>
      import('./research/DailyAdResearch').then((m) => {
        const DailyAdResearch = m.default;
        function DailyAdResearchModule({ apiKey, accessCode, onOpen }: NextModuleProps) {
          return createElement(DailyAdResearch, {
            apiKey,
            accessCode,
            // The landing module: no Back button (there is no Home in the new area).
            onOpenLibrary: () => onOpen('reflibrary'),
          });
        }
        return { default: DailyAdResearchModule };
      }),
  },
  {
    id: 'reflibrary',
    label: 'Reference Library',
    icon: '📁',
    load: () =>
      import('./research/ReferenceLibrary').then((m) => {
        const ReferenceLibrary = m.default;
        function ReferenceLibraryModule({ onOpen }: NextModuleProps) {
          return createElement(ReferenceLibrary, {
            onBack: () => onOpen(DEFAULT_NEXT_MODULE),
            onOpenResearch: () => onOpen('adresearch'),
          });
        }
        return { default: ReferenceLibraryModule };
      }),
  },
];
